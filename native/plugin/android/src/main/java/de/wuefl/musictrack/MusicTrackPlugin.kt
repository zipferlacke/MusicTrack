package de.wuefl.musictrack

import android.Manifest
import android.app.Activity
import android.os.Build
import android.util.Base64
import app.tauri.PermissionState
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

@InvokeArg
class FileArgs {
    lateinit var name: String
    lateinit var data: String
}

@InvokeArg
class ChannelArgs {
    lateinit var channel: Channel
}

@InvokeArg
class ConnectArgs {
    lateinit var device: String
    lateinit var channel: Channel
}

@InvokeArg
class DataArgs {
    lateinit var data: String
}

private const val NEARBY = "nearby"
private const val LOCATION = "location"

/** Befehle für die Webseite (host_start heißt hier hostStart, das übersetzt Tauri). Namen und Argumente passen zu js/native.js und js/jam/bluetooth_transport.js. */
@TauriPlugin(
    permissions = [
        Permission(
            strings = [
                Manifest.permission.BLUETOOTH_SCAN,
                Manifest.permission.BLUETOOTH_CONNECT,
                Manifest.permission.BLUETOOTH_ADVERTISE
            ],
            alias = NEARBY
        ),
        Permission(strings = [Manifest.permission.ACCESS_FINE_LOCATION], alias = LOCATION)
    ]
)
class MusicTrackPlugin(private val activity: Activity) : Plugin(activity) {
    private val bluetooth = Bluetooth(activity)

    private val bluetoothAlias = if (Build.VERSION.SDK_INT >= 31) NEARBY else LOCATION

    /** Führt [action] aus, sobald Bluetooth erlaubt ist. Fehler landen als Text bei der Webseite. */
    private fun withBluetooth(invoke: Invoke, action: () -> Unit) {
        if (getPermissionState(bluetoothAlias) != PermissionState.GRANTED) {
            requestPermissionForAlias(bluetoothAlias, invoke, "bluetoothPermission")
            return
        }
        attempt(invoke, action)
    }

    private fun attempt(invoke: Invoke, action: () -> Unit) {
        try {
            action()
        } catch (error: Exception) {
            invoke.reject(error.message ?: error.toString())
        }
    }

    @PermissionCallback
    fun bluetoothPermission(invoke: Invoke) {
        if (getPermissionState(bluetoothAlias) != PermissionState.GRANTED) {
            invoke.reject("Ohne die Freigabe für Geräte in der Nähe geht keine Bluetooth-Probe.")
            return
        }
        when (invoke.command) {
            "hostStart" -> hostStart(invoke)
            "scanStart" -> scanStart(invoke)
            "clientConnect" -> clientConnect(invoke)
            else -> invoke.reject("Unbekannter Befehl ${invoke.command}")
        }
    }

    @Command
    fun shareFile(invoke: Invoke) = attempt(invoke) {
        val args = invoke.parseArgs(FileArgs::class.java)
        openShareSheet(activity, args.name, Base64.decode(args.data, Base64.DEFAULT))
        invoke.resolveObject("shared")
    }

    @Command
    fun takeShared(invoke: Invoke) = attempt(invoke) {
        invoke.resolve(JSObject().apply { put("files", Inbox.take(activity)) })
    }

    @Command
    fun hostStart(invoke: Invoke) = withBluetooth(invoke) {
        val channel = invoke.parseArgs(ChannelArgs::class.java).channel
        bluetooth.startHost(channel, result(invoke))
    }

    @Command
    fun hostSend(invoke: Invoke) = attempt(invoke) {
        bluetooth.sendToAll(bytes(invoke), result(invoke))
    }

    @Command
    fun scanStart(invoke: Invoke) = withBluetooth(invoke) {
        bluetooth.startScan(invoke.parseArgs(ChannelArgs::class.java).channel)
        invoke.resolve()
    }

    @Command
    fun scanStop(invoke: Invoke) = attempt(invoke) {
        bluetooth.stopScan()
        invoke.resolve()
    }

    @Command
    fun clientConnect(invoke: Invoke) = withBluetooth(invoke) {
        val args = invoke.parseArgs(ConnectArgs::class.java)
        bluetooth.connect(args.device, args.channel, result(invoke))
    }

    @Command
    fun clientSend(invoke: Invoke) = attempt(invoke) {
        bluetooth.sendToHost(bytes(invoke), result(invoke))
    }

    @Command
    fun bluetoothStop(invoke: Invoke) = attempt(invoke) {
        bluetooth.stop()
        invoke.resolve()
    }

    private fun bytes(invoke: Invoke) = Base64.decode(invoke.parseArgs(DataArgs::class.java).data, Base64.DEFAULT)

    private fun result(invoke: Invoke): (String?) -> Unit = { error ->
        if (error == null) invoke.resolve() else invoke.reject(error)
    }
}
