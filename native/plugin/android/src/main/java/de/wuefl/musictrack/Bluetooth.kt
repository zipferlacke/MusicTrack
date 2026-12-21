package de.wuefl.musictrack

import android.annotation.SuppressLint
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattDescriptor
import android.bluetooth.BluetoothGattServer
import android.bluetooth.BluetoothGattServerCallback
import android.bluetooth.BluetoothGattService
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.bluetooth.BluetoothStatusCodes
import android.bluetooth.le.AdvertiseCallback
import android.bluetooth.le.AdvertiseData
import android.bluetooth.le.AdvertiseSettings
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanFilter
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.ParcelUuid
import android.util.Base64
import app.tauri.plugin.Channel
import app.tauri.plugin.JSObject
import java.io.ByteArrayOutputStream
import java.util.UUID

private val SERVICE: UUID = UUID.fromString("6d757369-6374-7261-636b-000000000001")
private val TO_HOST: UUID = UUID.fromString("6d757369-6374-7261-636b-000000000002")
private val FROM_HOST: UUID = UUID.fromString("6d757369-6374-7261-636b-000000000003")
private val SUBSCRIBE: UUID = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb")

private const val CONNECT_TIMEOUT_MS = 20_000L
private const val SEND_TIMEOUT_MS = 5_000L

/** Ergebnis an die Webseite, null = geklappt */
private typealias Done = (String?) -> Unit

/**
 * Bluetooth Low Energy für die gemeinsame Probe, als Probenleiter oder Mitspieler.
 * Android meldet sich auf verschiedenen Threads. Damit nichts durcheinander kommt, läuft alles über einen.
 */
@SuppressLint("MissingPermission") // Fragt MusicTrackPlugin vorher ab
class Bluetooth(private val context: Context) {
    private val manager = context.getSystemService(Context.BLUETOOTH_SERVICE) as BluetoothManager
    private val worker = Handler(HandlerThread("musictrack-bluetooth").apply { start() }.looper)

    private var host: Host? = null
    private var client: Client? = null
    private var scan: ScanCallback? = null

    private fun adapter() = manager.adapter?.takeIf { it.isEnabled } ?: throw Exception("Bluetooth ist ausgeschaltet.")

    fun startHost(channel: Channel, done: Done) {
        val adapter = adapter()
        val advertiser = adapter.bluetoothLeAdvertiser ?: throw Exception("Dieses Gerät kann keine Probe über Bluetooth anbieten.")
        worker.post {
            host?.close()
            host = Host(channel, done).also { it.open(advertiser) }
        }
    }

    fun sendToAll(data: ByteArray, done: Done) {
        worker.post { host?.send(data, done) ?: done("Keine Probe eröffnet") }
    }

    fun startScan(channel: Channel) {
        val scanner = adapter().bluetoothLeScanner ?: throw Exception("Bluetooth ist ausgeschaltet.")
        stopScan()
        val callback = object : ScanCallback() {
            override fun onScanResult(callbackType: Int, result: ScanResult) {
                channel.send(JSObject().apply {
                    put("id", result.device.address)
                    put("name", result.scanRecord?.deviceName ?: result.device.name)
                })
            }
        }
        scan = callback
        scanner.startScan(
            listOf(ScanFilter.Builder().setServiceUuid(ParcelUuid(SERVICE)).build()),
            ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build(),
            callback
        )
    }

    fun stopScan() {
        scan?.let { manager.adapter?.bluetoothLeScanner?.stopScan(it) }
        scan = null
    }

    fun connect(address: String, channel: Channel, done: Done) {
        val device = adapter().getRemoteDevice(address)
        worker.post {
            client?.close()
            client = Client(channel, done).also { it.open(device) }
        }
    }

    fun sendToHost(data: ByteArray, done: Done) {
        worker.post { client?.send(data, done) ?: done("Nicht verbunden") }
    }

    fun stop() {
        stopScan()
        worker.post {
            host?.close()
            host = null
            client?.close()
            client = null
        }
    }

    private fun Channel.event(type: String, fill: JSObject.() -> Unit = {}) = send(JSObject().apply {
        put("type", type)
        fill()
    })

    private fun Channel.data(peer: String, bytes: ByteArray) = event("data") {
        put("peer", peer)
        put("data", Base64.encodeToString(bytes, Base64.NO_WRAP))
    }

    /* ===== Probenleiter ===== */

    private inner class Host(private val channel: Channel, private var started: Done?) {
        private lateinit var server: BluetoothGattServer
        private lateinit var output: BluetoothGattCharacteristic
        private var advertising: (() -> Unit)? = null
        private val subscribers = LinkedHashMap<String, BluetoothDevice>()
        private val sizes = HashMap<String, Int>()
        private val longWrites = HashMap<String, ByteArrayOutputStream>()

        /** Laufende Sendung: Wer hat das Paket noch nicht? Android nimmt immer nur eines auf einmal an. */
        private var waiting = ArrayDeque<BluetoothDevice>()
        private var current: ByteArray? = null
        private var sent: Done? = null
        private val sendTimeout = Runnable { next() }

        fun open(advertiser: android.bluetooth.le.BluetoothLeAdvertiser) {
            server = manager.openGattServer(context, callback) ?: return finishStart("Bluetooth konnte nicht gestartet werden.")
            val input = BluetoothGattCharacteristic(
                TO_HOST,
                BluetoothGattCharacteristic.PROPERTY_WRITE or BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE,
                BluetoothGattCharacteristic.PERMISSION_WRITE
            )
            output = BluetoothGattCharacteristic(FROM_HOST, BluetoothGattCharacteristic.PROPERTY_NOTIFY, BluetoothGattCharacteristic.PERMISSION_READ)
            output.addDescriptor(BluetoothGattDescriptor(SUBSCRIBE, BluetoothGattDescriptor.PERMISSION_READ or BluetoothGattDescriptor.PERMISSION_WRITE))
            val service = BluetoothGattService(SERVICE, BluetoothGattService.SERVICE_TYPE_PRIMARY)
            service.addCharacteristic(input)
            service.addCharacteristic(output)

            val advertise = object : AdvertiseCallback() {
                override fun onStartSuccess(settings: AdvertiseSettings) = finishStart(null)
                override fun onStartFailure(errorCode: Int) = finishStart("Die Probe kann nicht angeboten werden (Fehler $errorCode).")
            }
            onServiceReady = {
                advertising = { advertiser.stopAdvertising(advertise) }
                advertiser.startAdvertising(
                    AdvertiseSettings.Builder()
                        .setAdvertiseMode(AdvertiseSettings.ADVERTISE_MODE_LOW_LATENCY)
                        .setTxPowerLevel(AdvertiseSettings.ADVERTISE_TX_POWER_HIGH)
                        .setConnectable(true)
                        .build(),
                    AdvertiseData.Builder().addServiceUuid(ParcelUuid(SERVICE)).build(),
                    // Der Name passt nicht mehr ins erste Paket
                    AdvertiseData.Builder().setIncludeDeviceName(true).build(),
                    advertise
                )
            }
            if (!server.addService(service)) finishStart("Bluetooth konnte nicht gestartet werden.")
        }

        private var onServiceReady: () -> Unit = {}

        private fun finishStart(error: String?) {
            worker.post {
                started?.invoke(error)
                started = null
            }
        }

        fun send(data: ByteArray, done: Done) {
            // Die Webseite wartet auf jedes Paket, deshalb gibt es hier keine Schlange
            if (sent != null) return done("Vorheriges Paket ist noch unterwegs")
            current = data
            sent = done
            waiting = ArrayDeque(subscribers.values)
            next()
        }

        private fun next() {
            worker.removeCallbacks(sendTimeout)
            val data = current ?: return
            while (true) {
                val device = waiting.removeFirstOrNull()
                if (device == null) {
                    current = null
                    val done = sent
                    sent = null
                    done?.invoke(null)
                    return
                }
                if (notify(device, data)) {
                    worker.postDelayed(sendTimeout, SEND_TIMEOUT_MS)
                    return
                }
            }
        }

        @Suppress("DEPRECATION")
        private fun notify(device: BluetoothDevice, data: ByteArray): Boolean =
            if (Build.VERSION.SDK_INT >= 33) {
                server.notifyCharacteristicChanged(device, output, false, data) == BluetoothStatusCodes.SUCCESS
            } else {
                output.value = data
                server.notifyCharacteristicChanged(device, output, false)
            }

        private val callback = object : BluetoothGattServerCallback() {
            override fun onServiceAdded(status: Int, service: BluetoothGattService) {
                worker.post {
                    if (status == BluetoothGatt.GATT_SUCCESS) onServiceReady()
                    else finishStart("Bluetooth konnte nicht gestartet werden (Fehler $status).")
                }
            }

            override fun onConnectionStateChange(device: BluetoothDevice, status: Int, newState: Int) {
                if (newState != BluetoothProfile.STATE_DISCONNECTED) return
                worker.post {
                    subscribers.remove(device.address)
                    sizes.remove(device.address)
                    longWrites.remove(device.address)
                    channel.event("left") { put("peer", device.address) }
                    reportSize()
                }
            }

            override fun onMtuChanged(device: BluetoothDevice, mtu: Int) {
                worker.post {
                    sizes[device.address] = mtu - 3
                    reportSize()
                }
            }

            override fun onNotificationSent(device: BluetoothDevice, status: Int) {
                worker.post { next() }
            }

            override fun onDescriptorWriteRequest(
                device: BluetoothDevice, requestId: Int, descriptor: BluetoothGattDescriptor,
                preparedWrite: Boolean, responseNeeded: Boolean, offset: Int, value: ByteArray
            ) {
                if (responseNeeded) server.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, 0, null)
                if (descriptor.uuid != SUBSCRIBE) return
                worker.post {
                    if (value.contentEquals(BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE)) subscribers[device.address] = device
                    else subscribers.remove(device.address)
                }
            }

            override fun onCharacteristicWriteRequest(
                device: BluetoothDevice, requestId: Int, characteristic: BluetoothGattCharacteristic,
                preparedWrite: Boolean, responseNeeded: Boolean, offset: Int, value: ByteArray
            ) {
                if (responseNeeded) server.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, offset, value)
                if (characteristic.uuid != TO_HOST) return
                worker.post {
                    // Zu große Pakete zerlegt Android selbst und schickt sie am Ende gesammelt los
                    if (preparedWrite) longWrites.getOrPut(device.address) { ByteArrayOutputStream() }.write(value)
                    else channel.data(device.address, value)
                }
            }

            override fun onExecuteWrite(device: BluetoothDevice, requestId: Int, execute: Boolean) {
                server.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, 0, null)
                worker.post {
                    val data = longWrites.remove(device.address)?.toByteArray()
                    if (execute && data != null) channel.data(device.address, data)
                }
            }
        }

        /** Alle bekommen dasselbe Paket, also zählt das Gerät mit der kleinsten Grenze */
        private fun reportSize() {
            val size = sizes.values.minOrNull() ?: return
            channel.event("size") { put("size", size) }
        }

        fun close() {
            worker.removeCallbacks(sendTimeout)
            started?.invoke("Abgebrochen")
            started = null
            sent?.invoke("Probe beendet")
            sent = null
            current = null
            try {
                advertising?.invoke()
                if (::server.isInitialized) server.close()
            } catch (error: Exception) {
                android.util.Log.w("MusicTrack", "Bluetooth beenden", error)
            }
        }
    }

    /* ===== Mitspieler ===== */

    private inner class Client(private val channel: Channel, private var connected: Done?) {
        private var gatt: BluetoothGatt? = null
        private var input: BluetoothGattCharacteristic? = null
        private var sent: Done? = null
        private val connectTimeout = Runnable { fail("Verbinden hat zu lange gedauert.") }

        fun open(device: BluetoothDevice) {
            worker.postDelayed(connectTimeout, CONNECT_TIMEOUT_MS)
            gatt = device.connectGatt(context, false, callback, BluetoothDevice.TRANSPORT_LE)
        }

        private fun finishConnect(error: String?) {
            worker.removeCallbacks(connectTimeout)
            connected?.invoke(error)
            connected = null
        }

        private fun fail(error: String) {
            val wasConnected = connected == null
            finishConnect(error)
            close()
            if (wasConnected) channel.event("stopped")
        }

        private val callback = object : BluetoothGattCallback() {
            override fun onConnectionStateChange(gatt: BluetoothGatt, status: Int, newState: Int) {
                worker.post {
                    if (this@Client.gatt == null) return@post
                    if (newState == BluetoothProfile.STATE_CONNECTED) {
                        gatt.requestConnectionPriority(BluetoothGatt.CONNECTION_PRIORITY_HIGH)
                        // Größere Pakete aushandeln. Klappt es nicht, geht es trotzdem weiter.
                        if (!gatt.requestMtu(517)) gatt.discoverServices()
                    } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                        fail("Bluetooth-Verbindung verloren.")
                    }
                }
            }

            override fun onMtuChanged(gatt: BluetoothGatt, mtu: Int, status: Int) {
                worker.post { if (input == null) gatt.discoverServices() }
            }

            override fun onServicesDiscovered(gatt: BluetoothGatt, status: Int) {
                worker.post {
                    val service = gatt.getService(SERVICE)
                    val output = service?.getCharacteristic(FROM_HOST)
                    val subscribe = output?.getDescriptor(SUBSCRIBE)
                    input = service?.getCharacteristic(TO_HOST)
                    if (input == null || output == null || subscribe == null) return@post fail("Das Gerät bietet keine MusicTrack-Probe an.")
                    gatt.setCharacteristicNotification(output, true)
                    enable(gatt, subscribe)
                }
            }

            override fun onDescriptorWrite(gatt: BluetoothGatt, descriptor: BluetoothGattDescriptor, status: Int) {
                worker.post {
                    if (status == BluetoothGatt.GATT_SUCCESS) finishConnect(null)
                    else fail("Verbinden fehlgeschlagen (Fehler $status).")
                }
            }

            override fun onCharacteristicWrite(gatt: BluetoothGatt, characteristic: BluetoothGattCharacteristic, status: Int) {
                worker.post {
                    val done = sent
                    sent = null
                    done?.invoke(if (status == BluetoothGatt.GATT_SUCCESS) null else "Senden fehlgeschlagen (Fehler $status)")
                }
            }

            // Ab Android 13
            override fun onCharacteristicChanged(gatt: BluetoothGatt, characteristic: BluetoothGattCharacteristic, value: ByteArray) {
                worker.post { channel.data("host", value) }
            }

            @Deprecated("Bis Android 12")
            @Suppress("DEPRECATION")
            override fun onCharacteristicChanged(gatt: BluetoothGatt, characteristic: BluetoothGattCharacteristic) {
                if (Build.VERSION.SDK_INT >= 33) return
                // Gleich kopieren, Android benutzt den Speicher weiter
                val value = characteristic.value.clone()
                worker.post { channel.data("host", value) }
            }
        }

        @Suppress("DEPRECATION")
        private fun enable(gatt: BluetoothGatt, descriptor: BluetoothGattDescriptor) {
            if (Build.VERSION.SDK_INT >= 33) {
                gatt.writeDescriptor(descriptor, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE)
            } else {
                descriptor.value = BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
                gatt.writeDescriptor(descriptor)
            }
        }

        @Suppress("DEPRECATION")
        fun send(data: ByteArray, done: Done) {
            val gatt = gatt ?: return done("Nicht verbunden")
            val input = input ?: return done("Nicht verbunden")
            if (sent != null) return done("Vorheriges Paket ist noch unterwegs")
            sent = done
            val started = if (Build.VERSION.SDK_INT >= 33) {
                gatt.writeCharacteristic(input, data, BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT) == BluetoothStatusCodes.SUCCESS
            } else {
                input.writeType = BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT
                input.value = data
                gatt.writeCharacteristic(input)
            }
            if (!started) {
                sent = null
                done("Senden fehlgeschlagen")
            }
        }

        fun close() {
            finishConnect("Abgebrochen")
            sent?.invoke("Verbindung beendet")
            sent = null
            gatt?.disconnect()
            gatt?.close()
            gatt = null
            input = null
        }
    }
}
