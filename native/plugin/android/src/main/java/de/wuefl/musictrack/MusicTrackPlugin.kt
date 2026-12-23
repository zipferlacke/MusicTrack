package de.wuefl.musictrack

import android.app.Activity
import android.util.Base64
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

/** Befehle für die Webseite (share_file heißt hier shareFile, das übersetzt Tauri). Namen und Argumente passen zu js/native.js. */
@TauriPlugin
class MusicTrackPlugin(private val activity: Activity) : Plugin(activity) {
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
    fun takeShared(invoke: Invoke) = attempt(invoke) {
        invoke.resolve(JSObject().apply { put("files", Inbox.take(activity)) })
    }
}
