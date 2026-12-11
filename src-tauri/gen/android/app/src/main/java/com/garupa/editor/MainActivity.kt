package com.garupa.editor

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.net.Uri
import android.provider.OpenableColumns
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import android.graphics.Bitmap
import android.media.MediaCodecList
import android.webkit.JavascriptInterface
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.File
import java.io.FilterInputStream
import java.io.InputStream
import java.io.RandomAccessFile
import java.util.concurrent.Executors
import org.json.JSONArray
import org.json.JSONObject

private const val MIN_WEBVIEW_MAJOR = 128
/** Host of the garupa-snapshot protocol (resource_manager.rs SNAPSHOT_FILE_SCHEME) as Android addresses it. */
private const val SNAPSHOT_FILE_HOST = "garupa-snapshot.localhost"

/**
 * A stream already positioned at the bytes asked for: a skip is answered as done without moving, and its size is
 * given as unknown, since the WebView would otherwise check the range's start against the length of this part alone
 * and refuse every range starting past it.
 */
private class PositionedStream(source: InputStream) : FilterInputStream(source) {
  override fun skip(n: Long): Long = if (n > 0) n else 0
  override fun available(): Int = 0
}

/*
 * The WebView applies a request's Range to an intercepted response itself, skipping the range's start in the body.
 * The snapshot protocol already answers 206 with exactly the bytes asked for, so that skip would drop the first
 * `start` bytes of them (and with them the whole answer once start >= length). This client hands such a body over
 * as a stream on which skipping does nothing, and otherwise forwards to wry's client.
 *
 * It forwards every method wry's RustWebViewClient overrides (wry 0.55.1: shouldInterceptRequest,
 * shouldOverrideUrlLoading, onPageStarted, onPageFinished, onReceivedError). When wry is upgraded, compare that
 * list: a method it newly overrides must be forwarded here too.
 */
private class SnapshotRangeClient(private val inner: WebViewClient) : WebViewClient() {
  override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
    val response = inner.shouldInterceptRequest(view, request) ?: return null
    if (request.url.host == SNAPSHOT_FILE_HOST && response.statusCode == 206) {
      response.data?.let { response.data = PositionedStream(it) }
    }
    return response
  }
  override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
    inner.shouldOverrideUrlLoading(view, request)
  override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) = inner.onPageStarted(view, url, favicon)
  override fun onPageFinished(view: WebView, url: String) = inner.onPageFinished(view, url)
  override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) =
    inner.onReceivedError(view, request, error)
}

class MainActivity : TauriActivity() {
  override val handleBackNavigation: Boolean = false
  private var webView: WebView? = null

  /*
   * Exports (project files, chart JSON, preview images) are saved where the user picks, with the system "save as"
   * (mobileRuntime.saveFileToDevice): the page writes the file into this app's cache, the bridge asks for a document
   * and copies the file into it, then reports the saved name (or a cancel) back to the page.
   */
  private data class PendingSave(val id: String, val source: File)
  private var pendingSave: PendingSave? = null
  private val saveLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
    val pending = pendingSave ?: return@registerForActivityResult
    pendingSave = null
    val uri = result.data?.data
    if (result.resultCode != RESULT_OK || uri == null) {
      pending.source.delete()
      reportSave(pending.id, null, null)
      return@registerForActivityResult
    }
    try {
      val output = contentResolver.openOutputStream(uri, "wt") ?: throw IllegalStateException("无法写入所选位置")
      output.use { out -> pending.source.inputStream().use { it.copyTo(out) } }
      reportSave(pending.id, displayName(uri) ?: "", null)
    } catch (error: Exception) {
      reportSave(pending.id, null, error.message ?: error.toString())
    } finally {
      pending.source.delete()
    }
  }

  /**
   * The device's names behind a recording's encoder, for the log (videoEncoderChoice.ts readEncoderHardware), and the
   * screen kept on while a recording runs (exportChartVideo.ts).
   */
  private inner class DeviceBridge {
    @JavascriptInterface
    fun keepScreenOn(on: Boolean) {
      runOnUiThread {
        if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      }
    }

    @JavascriptInterface
    fun videoEncoders(): String {
      val encoders = JSONArray()
      for (info in MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos) {
        if (!info.isEncoder || info.supportedTypes.none { it.equals("video/avc", ignoreCase = true) }) continue
        val entry = JSONObject().put("name", info.name)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
          entry.put("canonicalName", info.canonicalName).put("hardware", info.isHardwareAccelerated)
            .put("softwareOnly", info.isSoftwareOnly).put("vendor", info.isVendor).put("alias", info.isAlias)
        }
        encoders.put(entry)
      }
      val device = JSONObject().put("manufacturer", Build.MANUFACTURER).put("model", Build.MODEL)
        .put("hardware", Build.HARDWARE).put("board", Build.BOARD).put("sdk", Build.VERSION.SDK_INT)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        device.put("socManufacturer", Build.SOC_MANUFACTURER).put("socModel", Build.SOC_MODEL)
      }
      return JSONObject().put("device", device).put("h264Encoders", encoders).toString()
    }
  }

  private inner class FileBridge {
    @JavascriptInterface
    fun save(id: String, path: String, name: String, mime: String) {
      runOnUiThread {
        val source = File(path).canonicalFile
        val root = File(applicationInfo.dataDir).canonicalFile
        if (!source.path.startsWith(root.path + File.separator) || !source.isFile) {
          reportSave(id, null, "导出文件无效")
          return@runOnUiThread
        }
        if (pendingSave != null) {
          reportSave(id, null, "已有文件正在保存")
          return@runOnUiThread
        }
        pendingSave = PendingSave(id, source)
        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT)
          .addCategory(Intent.CATEGORY_OPENABLE)
          .setType(mime)
          .putExtra(Intent.EXTRA_TITLE, name)
        try {
          saveLauncher.launch(intent)
        } catch (_: ActivityNotFoundException) {
          pendingSave = null
          source.delete()
          reportSave(id, null, "系统不支持保存文件")
        }
      }
    }
  }

  private fun reportSave(id: String, name: String?, error: String?) {
    val result = JSONObject()
    if (name != null) result.put("saved", true).put("name", name)
    else {
      result.put("saved", false)
      if (error != null) result.put("error", error)
    }
    webView?.evaluateJavascript(
      "window.__garupaFileSaved && window.__garupaFileSaved(${JSONObject.quote(id)}, $result)", null)
  }

  private fun displayName(uri: Uri): String? =
    contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
      if (it.moveToFirst()) it.getString(0) else null
    }
  /*
   * The system HTTP proxy, for the native side's requests (src-tauri/src/system_proxy.rs): its HTTP client reads
   * no system proxy on Android, so behind a VPN in "system proxy" mode its requests went nowhere while the
   * WebView's worked. The default network's proxy is written to <app data>/cache/system-proxy.json here, at
   * start and whenever the default network or its properties change; the native side reads it per request.
   */
  private val proxyCallback = object : ConnectivityManager.NetworkCallback() {
    override fun onAvailable(network: Network) = writeSystemProxy()
    override fun onLost(network: Network) = writeSystemProxy()
    override fun onLinkPropertiesChanged(network: Network, linkProperties: LinkProperties) = writeSystemProxy()
  }

  private fun writeSystemProxy() {
    try {
      val manager = getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
      val proxy = manager.defaultProxy
      val json = JSONObject()
      val host = proxy?.host
      if (proxy != null && !host.isNullOrEmpty() && proxy.port > 0) {
        json.put("host", host).put("port", proxy.port)
        json.put("exclusions", JSONArray(proxy.exclusionList.toList()))
      } else if (proxy != null && proxy.pacFileUrl != null && proxy.pacFileUrl != Uri.EMPTY) {
        json.put("pac", true)
      }
      val directory = File(applicationInfo.dataDir, "cache")
      directory.mkdirs()
      // Replaced in one step: a reader never sees half a file.
      val temporary = File(directory, "system-proxy.json.tmp")
      temporary.writeText(json.toString())
      if (!temporary.renameTo(File(directory, "system-proxy.json"))) temporary.delete()
    } catch (_: Exception) {
      // Without the file the native side connects directly, as it did before.
    }
  }

  override fun onDestroy() {
    try {
      (getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager).unregisterNetworkCallback(proxyCallback)
    } catch (_: Exception) {
    }
    super.onDestroy()
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    // Before the native side starts, so that its first request already finds the proxy.
    writeSystemProxy()
    try {
      (getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager).registerDefaultNetworkCallback(proxyCallback)
    } catch (_: Exception) {
    }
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

  /*
   * The byte channel (src/nativeByteChannel.ts). The IPC here cannot carry a binary request body, so a page sent
   * bytes as base64 text encoded on its main thread. Instead it posts ArrayBuffers to window.GarupaBytes: each
   * message is a file's token (36 ASCII bytes, a UUID), the offset the piece belongs at (16 ASCII digits), then
   * the piece. Pieces are appended to <app data>/cache/uploads/<token>.bin, where the native side takes the file
   * (lib.rs uploaded_file_path). Each piece is answered with the token, a line break and an error text, empty on
   * success. Without the webview feature the object is absent and the page keeps to base64.
   */
  private val uploadWriter = Executors.newSingleThreadExecutor()
  private fun installByteChannel(webView: WebView) {
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) ||
      !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_ARRAY_BUFFER)) return
    val directory = File(applicationInfo.dataDir, "cache/uploads")
    // Files left by an earlier run were never taken.
    directory.deleteRecursively()
    directory.mkdirs()
    val tokenPattern = Regex("[0-9a-fA-F-]{36}")
    WebViewCompat.addWebMessageListener(webView, "GarupaBytes", setOf("*"), object : WebViewCompat.WebMessageListener {
      override fun onPostMessage(view: WebView, message: WebMessageCompat, sourceOrigin: Uri, isMainFrame: Boolean,
        replyProxy: JavaScriptReplyProxy) {
        if (!isMainFrame || message.type != WebMessageCompat.TYPE_ARRAY_BUFFER) return
        val bytes = message.arrayBuffer
        if (bytes.size < 52) return
        val token = String(bytes, 0, 36, Charsets.US_ASCII)
        if (!tokenPattern.matches(token)) return
        val offset = String(bytes, 36, 16, Charsets.US_ASCII).toLongOrNull()
        uploadWriter.execute {
          val error = try {
            if (offset == null) throw IllegalArgumentException("invalid piece offset")
            RandomAccessFile(File(directory, "$token.bin"), "rw").use { file ->
              // Pieces arrive in order: one that is not at the end of the file was lost or repeated.
              if (file.length() != offset) throw IllegalStateException("piece out of order")
              file.seek(offset)
              file.write(bytes, 52, bytes.size - 52)
            }
            ""
          } catch (failure: Exception) {
            failure.message ?: failure.toString()
          }
          runOnUiThread { replyProxy.postMessage("$token\n$error") }
        }
      }
    })
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    this.webView = webView
    webView.addJavascriptInterface(FileBridge(), "GarupaFiles")
    webView.addJavascriptInterface(DeviceBridge(), "GarupaDevice")
    installByteChannel(webView)
    // wry sets its client after this callback returns (main_pipe.rs: setWebView, then setWebViewClient), so the
    // wrapping is posted behind it.
    webView.post {
      if (!WebViewFeature.isFeatureSupported(WebViewFeature.GET_WEB_VIEW_CLIENT)) return@post
      val client = WebViewCompat.getWebViewClient(webView)
      if (client !is SnapshotRangeClient) webView.webViewClient = SnapshotRangeClient(client)
    }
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
