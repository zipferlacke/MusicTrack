package de.wuefl.musictrack

import android.app.Activity
import android.graphics.Color
import android.util.Base64
import android.webkit.WebView
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

@InvokeArg
class FileArgs {
    lateinit var name: String
    lateinit var data: String
}

@InvokeArg
class BarArgs {
    lateinit var color: String
    var dark: Boolean = false
}

/** Befehle für die Webseite (share_file heißt hier shareFile, das übersetzt Tauri). Namen und Argumente passen zu js/native.js. */
@TauriPlugin
class MusicTrackPlugin(private val activity: Activity) : Plugin(activity) {
    override fun load(webView: WebView) {
        super.load(webView)
        keepClearOfBars(activity)
    }

    private fun attempt(invoke: Invoke, action: () -> Unit) {
        try {
            action()
        } catch (error: Exception) {
            invoke.reject(error.message ?: error.toString())
        }
    }

    @Command
    fun shareFile(invoke: Invoke) = attempt(invoke) {
        val args = invoke.parseArgs(FileArgs::class.java)
        openShareSheet(activity, args.name, Base64.decode(args.data, Base64.DEFAULT))
        invoke.resolveObject("shared")
    }

    @Command
    fun setBars(invoke: Invoke) = attempt(invoke) {
        val args = invoke.parseArgs(BarArgs::class.java)
        val color = Color.parseColor(args.color)
        activity.runOnUiThread { colorBars(activity, color, args.dark) }
        invoke.resolve()
    }

    @Command
    fun takeShared(invoke: Invoke) = attempt(invoke) {
        invoke.resolve(JSObject().apply { put("files", Inbox.take(activity)) })
    }
}
