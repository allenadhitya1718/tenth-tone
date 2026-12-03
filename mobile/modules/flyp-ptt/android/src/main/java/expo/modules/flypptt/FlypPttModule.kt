package expo.modules.flypptt

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// Apple's Push to Talk exists only on iPhone. Android's background walkie
// uses a high-priority FCM push and a foreground service instead, so this
// stub only answers "not supported" and ignores every call, keeping the JS
// side (src/features/chat/walkie/ptt.ts) the same on both platforms.
class FlypPttModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("FlypPtt")

    Events(
      "pushToken", "joined", "left", "incomingPush", "audioActivated", "audioDeactivated",
      "transmissionRequested", "transmissionEnded", "error"
    )

    Function("isSupported") { false }

    Function("getState") {
      mapOf("supported" to false, "ready" to false, "audioActive" to false, "transmitting" to false)
    }

    Function("takePending") { emptyList<Map<String, Any>>() }

    AsyncFunction("joinChannel") { _: String, _: String, _: String?, _: String?, _: String? -> false }

    AsyncFunction("leaveChannel") { _: String -> false }

    Function("setActiveSpeaker") { _: String? -> }

    Function("setTransmitting") { _: Boolean -> }
  }
}
