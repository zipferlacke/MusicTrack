package de.wuefl.musictrack

import android.app.Activity
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import android.util.Base64
import androidx.core.content.FileProvider
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import java.io.File
import java.util.UUID

private const val MAX_BYTES = 30L * 1024 * 1024
private val MUSIC_FILE = Regex(""".*\.(mxl|musicxml|xml|mei)(\.txt)?$""", RegexOption.IGNORE_CASE)

/** Eigener Name, damit es keinen Streit mit dem FileProvider von Tauri gibt */
class ShareProvider : FileProvider()

/** Öffnet das Teilen-Menü von Android, dort steht auch Quick Share. */
fun openShareSheet(activity: Activity, name: String, bytes: ByteArray) {
    val folder = File(activity.cacheDir, "teilen")
    folder.deleteRecursively()
    folder.mkdirs()
    val file = File(folder, File(name).name)
    file.writeBytes(bytes)

    val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.teilen", file)
    val intent = Intent(Intent.ACTION_SEND).apply {
        type = "application/octet-stream"
        putExtra(Intent.EXTRA_STREAM, uri)
        clipData = ClipData.newRawUri(name, uri)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    activity.startActivity(Intent.createChooser(intent, name))
}

/** Hier warten Dateien aus anderen Apps, bis die Webseite sie abholt. */
object Inbox {
    private fun folder(context: Context) = File(context.filesDir, "eingang").apply { mkdirs() }

    fun add(context: Context, uri: Uri) {
        val name = displayName(context, uri) ?: return
        if (!MUSIC_FILE.matches(name)) return
        val target = File(File(folder(context), UUID.randomUUID().toString()).apply { mkdirs() }, File(name).name)
        val complete = context.contentResolver.openInputStream(uri)?.use { input ->
            target.outputStream().use { output ->
                val buffer = ByteArray(64 * 1024)
                var total = 0L
                while (true) {
                    val count = input.read(buffer)
                    if (count < 0) break
                    total += count
                    if (total > MAX_BYTES) return@use false
                    output.write(buffer, 0, count)
                }
                true
            }
        } ?: false
        if (!complete) target.parentFile?.deleteRecursively()
    }

    fun take(context: Context): JSArray {
        val files = JSArray()
        folder(context).listFiles()?.sortedBy { it.lastModified() }?.forEach { entry ->
            entry.listFiles()?.forEach { file ->
                files.put(JSObject().apply {
                    put("name", file.name)
                    put("data", Base64.encodeToString(file.readBytes(), Base64.NO_WRAP))
                })
            }
            entry.deleteRecursively()
        }
        return files
    }

    private fun displayName(context: Context, uri: Uri): String? {
        // Nur Dateien, die eine andere App ausdrücklich freigibt
        if (uri.scheme != "content") return null
        return context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) cursor.getString(0) else null
        }
    }
}

/** Nimmt geteilte Dateien an und öffnet dann die App. */
class ReceiveActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        for (uri in incoming(intent)) {
            // Die eigenen Dateien der App gibt niemand über diesen Weg heraus
            if (uri.authority == "$packageName.teilen") continue
            try {
                Inbox.add(this, uri)
            } catch (error: Exception) {
                android.util.Log.w("MusicTrack", "Datei nicht lesbar", error)
            }
        }
        packageManager.getLaunchIntentForPackage(packageName)?.let(::startActivity)
        finish()
    }

    @Suppress("DEPRECATION")
    private fun incoming(intent: Intent): List<Uri> = when (intent.action) {
        Intent.ACTION_VIEW -> listOfNotNull(intent.data)
        Intent.ACTION_SEND -> listOfNotNull(
            if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
            else intent.getParcelableExtra(Intent.EXTRA_STREAM)
        )
        Intent.ACTION_SEND_MULTIPLE ->
            (if (Build.VERSION.SDK_INT >= 33) intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
            else intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)) ?: emptyList()
        else -> emptyList()
    }
}
