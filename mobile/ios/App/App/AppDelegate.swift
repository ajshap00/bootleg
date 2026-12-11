import UIKit
import AVFoundation
import WebKit
import Capacitor

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // Music app: the .playback category keeps HTML <audio> playing when the phone is locked or
        // the app is in the background (needs UIBackgroundModes = audio in Info.plist) and ignores
        // the silent switch. Default mode, no mixWithOthers, so Bootleg owns Now Playing.
        do {
            try AVAudioSession.sharedInstance().setCategory(.playback, mode: .default, options: [])
            try AVAudioSession.sharedInstance().setActive(true)
        } catch {
            print("Bootleg: could not configure the audio session: \(error)")
        }
        NotificationCenter.default.addObserver(self, selector: #selector(audioRouteChanged(_:)),
                                               name: AVAudioSession.routeChangeNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(audioInterrupted(_:)),
                                               name: AVAudioSession.interruptionNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(mediaServicesReset(_:)),
                                               name: AVAudioSession.mediaServicesWereResetNotification, object: nil)
        return true
    }

    /// Run a line of JavaScript in every Capacitor web view (the web player listens on window).
    func dispatchToWeb(_ script: String) {
        DispatchQueue.main.async {
            for scene in UIApplication.shared.connectedScenes {
                guard let windowScene = scene as? UIWindowScene else { continue }
                for window in windowScene.windows {
                    guard let vc = window.rootViewController as? CAPBridgeViewController else { continue }
                    vc.webView?.evaluateJavaScript(script, completionHandler: nil)
                }
            }
        }
    }

    /// CarPlay unplugged, headphones pulled out, Bluetooth gone: iOS pauses the sounding <audio>
    /// element, but the web player cannot tell that pause from a call. Tell it, so it stays paused
    /// (and pauses anything still loading) instead of resuming later out of the phone speaker.
    @objc func audioRouteChanged(_ note: Notification) {
        guard let raw = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
              AVAudioSession.RouteChangeReason(rawValue: raw) == .oldDeviceUnavailable else { return }
        dispatchToWeb("window.dispatchEvent(new Event('bootleg-route-lost'))")
    }

    /// A call, Siri or another app took the audio session (began), or gave it back (ended). WKWebView
    /// does not reliably expose this to the page, so the web player is told here; on ended it decides
    /// whether to resume from shouldResume (false: another app took the audio, stay paused).
    @objc func audioInterrupted(_ note: Notification) {
        guard let info = note.userInfo,
              let typeRaw = info[AVAudioSessionInterruptionTypeKey] as? UInt,
              let type = AVAudioSession.InterruptionType(rawValue: typeRaw) else { return }
        if type == .began {
            dispatchToWeb("window.dispatchEvent(new Event('bootleg-interruption-began'))")
        } else if type == .ended {
            var shouldResume = false
            if let optionsRaw = info[AVAudioSessionInterruptionOptionKey] as? UInt {
                shouldResume = AVAudioSession.InterruptionOptions(rawValue: optionsRaw).contains(.shouldResume)
            }
            do {
                try AVAudioSession.sharedInstance().setActive(true)
            } catch {
                print("Bootleg: could not reactivate the audio session after an interruption: \(error)")
            }
            dispatchInterruptionEnded(shouldResume: shouldResume)
        }
    }

    /// The media server restarted: every audio session setting is gone. Set it up again and let the
    /// web player repair its source, without resuming by itself.
    @objc func mediaServicesReset(_ note: Notification) {
        do {
            try AVAudioSession.sharedInstance().setCategory(.playback, mode: .default, options: [])
            try AVAudioSession.sharedInstance().setActive(true)
        } catch {
            print("Bootleg: could not restore the audio session after a media services reset: \(error)")
        }
        dispatchInterruptionEnded(shouldResume: false)
    }

    func dispatchInterruptionEnded(shouldResume: Bool) {
        let flag = shouldResume ? "true" : "false"
        dispatchToWeb("window.dispatchEvent(new CustomEvent('bootleg-interruption-ended', { detail: { shouldResume: \(flag) } }))")
    }

    func applicationWillResignActive(_ application: UIApplication) {
        // Sent when the application is about to move from active to inactive state. This can occur for certain types of temporary interruptions (such as an incoming phone call or SMS message) or when the user quits the application and it begins the transition to the background state.
        // Use this method to pause ongoing tasks, disable timers, and invalidate graphics rendering callbacks. Games should use this method to pause the game.
    }

    func applicationDidEnterBackground(_ application: UIApplication) {
        // Use this method to release shared resources, save user data, invalidate timers, and store enough application state information to restore your application to its current state in case it is terminated later.
        // If your application supports background execution, this method is called instead of applicationWillTerminate: when the user quits.
    }

    func applicationWillEnterForeground(_ application: UIApplication) {
        // Called as part of the transition from the background to the active state; here you can undo many of the changes made on entering the background.
    }

    func applicationDidBecomeActive(_ application: UIApplication) {
        // Restart any tasks that were paused (or not yet started) while the application was inactive. If the application was previously in the background, optionally refresh the user interface.
    }

    func applicationWillTerminate(_ application: UIApplication) {
        // Called when the application is about to terminate. Save data if appropriate. See also applicationDidEnterBackground:.
    }

    func application(_ application: UIApplication,
                     configurationForConnecting connectingSceneSession: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let config = UISceneConfiguration(name: "Default Configuration",
                                          sessionRole: connectingSceneSession.role)
        config.delegateClass = SceneDelegate.self
        return config
    }
}
