import Foundation

public enum AppName {
    /// The name people see. Read from each target's Info.plist (`AppName`), which XcodeGen fills
    /// from the `APP_NAME` build setting in `name.xcconfig`, at the root of the repository.
    public static let text = Bundle.main.object(forInfoDictionaryKey: "AppName") as? String ?? ""
}
