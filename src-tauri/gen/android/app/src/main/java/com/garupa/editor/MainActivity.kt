package com.garupa.editor

import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AlertDialog
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.WebViewCompat

private const val MIN_WEBVIEW_MAJOR = 128

class MainActivity : TauriActivity() {
  override val handleBackNavigation: Boolean = false
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    // The whole app is full screen, as the original is: the page draws under the system bars and
    // into the display cutout, and keeps its controls clear of the cutout by the CSS safe-area
    // insets (useUiViewport).
    WindowCompat.setDecorFitsSystemWindows(window, false)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      window.attributes = window.attributes.apply {
        layoutInDisplayCutoutMode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
          WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
        } else {
          WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
        }
      }
    }
    hideSystemBars()
    warnOutdatedWebView()
  }

  // A dialog, the keyboard or a swipe brings the bars back; hide them again on returning.
  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus) hideSystemBars()
  }

  private fun hideSystemBars() {
    WindowInsetsControllerCompat(window, window.decorView).apply {
      systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      hide(WindowInsetsCompat.Type.systemBars())
    }
  }

  /*
   * The page lays itself out with CSS zoom. A WebView older than Chromium 128 reports the rects of zoomed elements
   * unzoomed while touches stay in screen pixels, so no button of the page can be hit: say so natively (the page's
   * own dialogs could not be tapped either) and point at the store page of the WebView in use.
   */
  private fun warnOutdatedWebView() {
    val webView = WebViewCompat.getCurrentWebViewPackage(this) ?: return
    val major = webView.versionName?.substringBefore('.')?.toIntOrNull() ?: return
    if (major >= MIN_WEBVIEW_MAJOR) return
    AlertDialog.Builder(this)
      .setMessage("检测到系统 WebView 版本过低，请前往应用商店更新。")
      .setCancelable(false)
      .setNegativeButton("忽略", null)
      .setPositiveButton("确定") { _, _ -> openStorePage(webView.packageName) }
      .show()
  }

  private fun openStorePage(packageName: String) {
    try {
      startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=$packageName")))
    } catch (_: ActivityNotFoundException) {
      try {
        startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/apps/details?id=$packageName")))
      } catch (_: ActivityNotFoundException) {
      }
    }
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    // The back key is the page's 返回 (window.__garupaAndroidBack, mobileRuntime): it closes a dialog, leaves a page or
    // the live; only with nothing to go back from (the title) does it close the app.
    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        webView.evaluateJavascript("window.__garupaAndroidBack ? window.__garupaAndroidBack() : false") { handled ->
          if (handled != "true") finish()
        }
      }
    })
  }
}
