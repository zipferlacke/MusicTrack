package de.wuefl.musictrack

import android.app.Activity
import android.view.View
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat

private fun contentOf(activity: Activity): View = activity.findViewById(android.R.id.content)

/** Die Seite endet dort, wo Uhr, Kamera, Navigation oder Tastatur anfangen. So liegt nie etwas darunter. */
fun keepClearOfBars(activity: Activity) {
    activity.runOnUiThread {
        val content = contentOf(activity)
        ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
            val space = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime()
            )
            view.setPadding(space.left, space.top, space.right, space.bottom)
            // Sonst hält die Webseite denselben Abstand noch einmal
            WindowInsetsCompat.CONSUMED
        }
        ViewCompat.requestApplyInsets(content)
    }
}

/** Der Rand um die Seite bekommt ihre Farbe, Uhr und Symbole bleiben lesbar */
fun colorBars(activity: Activity, color: Int, dark: Boolean) {
    contentOf(activity).setBackgroundColor(color)
    WindowCompat.getInsetsController(activity.window, activity.window.decorView).apply {
        isAppearanceLightStatusBars = !dark
        isAppearanceLightNavigationBars = !dark
    }
}
