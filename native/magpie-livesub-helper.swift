import AppKit
import AVFoundation
import CoreMedia
import Darwin
import Foundation
import ScreenCaptureKit

private let outputSink = OutputSink()

private final class OutputSink {
    private let lock = NSLock()

    func send(_ object: [String: Any]) {
        guard JSONSerialization.isValidJSONObject(object),
              let data = try? JSONSerialization.data(withJSONObject: object),
              var line = String(data: data, encoding: .utf8)
        else { return }
        line.append("\n")
        lock.lock()
        defer { lock.unlock() }
        FileHandle.standardOutput.write(Data(line.utf8))
    }

    func status(_ value: String, _ details: [String: Any] = [:]) {
        var object: [String: Any] = ["type": "status", "status": value]
        details.forEach { object[$0.key] = $0.value }
        send(object)
    }

    func error(_ message: String, code: String? = nil) {
        var object: [String: Any] = ["type": "error", "message": message]
        if let code { object["code"] = code }
        send(object)
    }
}

private struct StartOptions {
    let sampleRate: Double
    let channels: Int
    let targetLanguage: String?

    init?(object: [String: Any]) {
        let requestedRate = object["sampleRate"] as? Double ?? 24_000
        let requestedChannels = object["channels"] as? Int ?? 1
        guard requestedRate > 0, requestedChannels > 0 else { return nil }
        sampleRate = requestedRate
        channels = requestedChannels
        targetLanguage = object["targetLanguage"] as? String
    }
}

private final class AudioConverter {
    private let outputFormat: AVAudioFormat
    private var converter: AVAudioConverter?
    private var inputFormat: AVAudioFormat?

    init() {
        outputFormat = AVAudioFormat(
            commonFormat: .pcmFormatInt16,
            sampleRate: 24_000,
            channels: 1,
            interleaved: true
        )!
    }

    func convert(sampleBuffer: CMSampleBuffer) -> Data? {
        guard let sourceFormat = makeFormat(sampleBuffer: sampleBuffer),
              let source = makePCMBuffer(sampleBuffer: sampleBuffer, format: sourceFormat)
        else { return fallback(sampleBuffer: sampleBuffer) }

        if inputFormat?.sampleRate != sourceFormat.sampleRate ||
            inputFormat?.channelCount != sourceFormat.channelCount ||
            inputFormat?.isInterleaved != sourceFormat.isInterleaved ||
            inputFormat?.commonFormat != sourceFormat.commonFormat {
            converter = AVAudioConverter(from: sourceFormat, to: outputFormat)
            inputFormat = sourceFormat
        }

        guard let converter else { return fallback(sampleBuffer: sampleBuffer) }
        let ratio = outputFormat.sampleRate / sourceFormat.sampleRate
        let capacity = AVAudioFrameCount(max(1, Int(ceil(Double(source.frameLength) * ratio)) + 2))
        guard let destination = AVAudioPCMBuffer(pcmFormat: outputFormat, frameCapacity: capacity) else {
            return fallback(sampleBuffer: sampleBuffer)
        }

        var conversionError: NSError?
        var supplied = false
        let status = converter.convert(to: destination, error: &conversionError) { _, inputStatus in
            if supplied {
                inputStatus.pointee = .noDataNow
                return nil
            }
            supplied = true
            inputStatus.pointee = .haveData
            return source
        }
        guard status != .error, conversionError == nil, destination.frameLength > 0,
              let channels = destination.int16ChannelData
        else { return fallback(sampleBuffer: sampleBuffer) }

        let byteCount = Int(destination.frameLength) * MemoryLayout<Int16>.size
        return Data(bytes: channels[0], count: byteCount)
    }

    private func makeFormat(sampleBuffer: CMSampleBuffer) -> AVAudioFormat? {
        guard let description = CMSampleBufferGetFormatDescription(sampleBuffer),
              let asbd = CMAudioFormatDescriptionGetStreamBasicDescription(description)
        else { return nil }
        return AVAudioFormat(streamDescription: asbd)
    }

    private func makePCMBuffer(sampleBuffer: CMSampleBuffer, format: AVAudioFormat) -> AVAudioPCMBuffer? {
        let frameCount = AVAudioFrameCount(CMSampleBufferGetNumSamples(sampleBuffer))
        guard frameCount > 0,
              let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frameCount)
        else { return nil }
        buffer.frameLength = frameCount

        var requiredSize = 0
        var retainedBlock: CMBlockBuffer?
        let firstStatus = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
            sampleBuffer,
            bufferListSizeNeededOut: &requiredSize,
            bufferListOut: nil,
            bufferListSize: 0,
            blockBufferAllocator: nil,
            blockBufferMemoryAllocator: nil,
            flags: 0,
            blockBufferOut: &retainedBlock
        )
        guard firstStatus == noErr, requiredSize > 0 else { return nil }

        let bufferCount = max(1, (requiredSize - MemoryLayout<AudioBufferList>.size) / MemoryLayout<AudioBuffer>.size + 1)
        let sourceList = AudioBufferList.allocate(maximumBuffers: bufferCount)
        defer { sourceList.unsafeMutablePointer.deallocate() }
        let status = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
            sampleBuffer,
            bufferListSizeNeededOut: &requiredSize,
            bufferListOut: sourceList.unsafeMutablePointer,
            bufferListSize: requiredSize,
            blockBufferAllocator: nil,
            blockBufferMemoryAllocator: nil,
            flags: 0,
            blockBufferOut: &retainedBlock
        )
        guard status == noErr else { return nil }

        let sourceBuffers = UnsafeMutableAudioBufferListPointer(sourceList.unsafeMutablePointer)
        let destinationBuffers = UnsafeMutableAudioBufferListPointer(buffer.mutableAudioBufferList)
        guard sourceBuffers.count == destinationBuffers.count else { return nil }
        for index in sourceBuffers.indices {
            let source = sourceBuffers[index]
            let destination = destinationBuffers[index]
            guard let sourceData = source.mData, let destinationData = destination.mData else { return nil }
            let bytesToCopy = min(Int(source.mDataByteSize), Int(destination.mDataByteSize))
            memcpy(destinationData, sourceData, bytesToCopy)
        }
        return buffer
    }

    // ScreenCaptureKit normally provides linear PCM. This path keeps capture useful if
    // AVAudioConverter rejects a device format or the OS returns an unusual layout.
    private func fallback(sampleBuffer: CMSampleBuffer) -> Data? {
        guard let description = CMSampleBufferGetFormatDescription(sampleBuffer),
              let asbd = CMAudioFormatDescriptionGetStreamBasicDescription(description)
        else { return nil }
        let frameCount = CMSampleBufferGetNumSamples(sampleBuffer)
        guard frameCount > 0 else { return nil }

        var requiredSize = 0
        var retainedBlock: CMBlockBuffer?
        guard CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
            sampleBuffer,
            bufferListSizeNeededOut: &requiredSize,
            bufferListOut: nil,
            bufferListSize: 0,
            blockBufferAllocator: nil,
            blockBufferMemoryAllocator: nil,
            flags: 0,
            blockBufferOut: &retainedBlock
        ) == noErr, requiredSize > 0 else { return nil }
        let bufferCount = max(1, (requiredSize - MemoryLayout<AudioBufferList>.size) / MemoryLayout<AudioBuffer>.size + 1)
        let sourceList = AudioBufferList.allocate(maximumBuffers: bufferCount)
        defer { sourceList.unsafeMutablePointer.deallocate() }
        guard CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
            sampleBuffer,
            bufferListSizeNeededOut: &requiredSize,
            bufferListOut: sourceList.unsafeMutablePointer,
            bufferListSize: requiredSize,
            blockBufferAllocator: nil,
            blockBufferMemoryAllocator: nil,
            flags: 0,
            blockBufferOut: &retainedBlock
        ) == noErr else { return nil }

        let buffers = UnsafeMutableAudioBufferListPointer(sourceList.unsafeMutablePointer)
        guard !buffers.isEmpty else { return nil }
        let channels = max(1, Int(asbd.pointee.mChannelsPerFrame))
        let sourceRate = asbd.pointee.mSampleRate
        let sourceBits = Int(asbd.pointee.mBitsPerChannel)
        let bytesPerSample = max(1, (sourceBits + 7) / 8)
        let isFloat = (asbd.pointee.mFormatFlags & kAudioFormatFlagIsFloat) != 0
        let isSigned = (asbd.pointee.mFormatFlags & kAudioFormatFlagIsSignedInteger) != 0
        guard isFloat || isSigned, bytesPerSample == 2 || bytesPerSample == 4 else { return nil }
        let outputCount = max(1, Int(ceil(Double(frameCount) * 24_000 / sourceRate)))
        var output = Data(capacity: outputCount * MemoryLayout<Int16>.size)
        output.reserveCapacity(outputCount * MemoryLayout<Int16>.size)
        let interleaved = (asbd.pointee.mFormatFlags & kAudioFormatFlagIsNonInterleaved) == 0 || buffers.count == 1

        func readSample(_ pointer: UnsafeMutableRawPointer, _ byteOffset: Int) -> Float {
            let samplePointer = pointer.advanced(by: byteOffset)
            if isFloat {
                if bytesPerSample == 4 { return samplePointer.load(as: Float.self) }
                return 0
            }
            if bytesPerSample == 2 {
                return Float(samplePointer.load(as: Int16.self)) / 32768
            }
            return Float(samplePointer.load(as: Int32.self)) / 2_147_483_648
        }

        for index in 0..<outputCount {
            let sourceIndex = min(frameCount - 1, Int(Double(index) * sourceRate / 24_000))
            var sum: Float = 0
            if interleaved {
                guard let pointer = buffers[0].mData else { return nil }
                let bytesPerFrame = max(bytesPerSample * channels, Int(buffers[0].mNumberChannels) * bytesPerSample)
                for channel in 0..<channels {
                    sum += readSample(pointer, sourceIndex * bytesPerFrame + channel * bytesPerSample)
                }
            } else {
                for channel in 0..<min(channels, buffers.count) {
                    guard let pointer = buffers[channel].mData else { return nil }
                    sum += readSample(pointer, sourceIndex * bytesPerSample)
                }
            }
            let value = Int16(max(-1, min(1, sum / Float(channels))) * 32767)
            var littleEndian = value.littleEndian
            withUnsafeBytes(of: &littleEndian) { output.append(contentsOf: $0) }
        }
        return output
    }
}

private final class SubtitleView: NSView {
    private let sourceLabel = NSTextField(labelWithString: "")
    private let translationLabel = NSTextField(labelWithString: "")
    private let hideButton = NSButton(title: "−", target: nil, action: nil)
    private let closeButton = NSButton(title: "×", target: nil, action: nil)
    var onHide: (() -> Void)?
    var onClose: (() -> Void)?

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        wantsLayer = true
        layer?.backgroundColor = NSColor.black.withAlphaComponent(0.78).cgColor
        layer?.cornerRadius = 12
        layer?.borderColor = NSColor.white.withAlphaComponent(0.15).cgColor
        layer?.borderWidth = 1
        sourceLabel.textColor = .white
        sourceLabel.font = .systemFont(ofSize: 22, weight: .regular)
        sourceLabel.maximumNumberOfLines = 3
        sourceLabel.lineBreakMode = .byWordWrapping
        translationLabel.textColor = NSColor(calibratedRed: 0.96, green: 0.85, blue: 0.40, alpha: 1)
        translationLabel.font = .systemFont(ofSize: 20, weight: .medium)
        translationLabel.maximumNumberOfLines = 3
        translationLabel.lineBreakMode = .byWordWrapping
        for button in [hideButton, closeButton] {
            button.bezelStyle = .smallSquare
            button.isBordered = false
            button.font = .systemFont(ofSize: 18, weight: .medium)
            button.contentTintColor = NSColor.white.withAlphaComponent(0.85)
            addSubview(button)
        }
        hideButton.target = self
        hideButton.action = #selector(hidePressed)
        closeButton.target = self
        closeButton.action = #selector(closePressed)
        addSubview(sourceLabel)
        addSubview(translationLabel)
    }

    required init?(coder: NSCoder) { fatalError("SubtitleView does not support NSCoder") }

    override func layout() {
        super.layout()
        let buttonWidth: CGFloat = 26
        closeButton.frame = NSRect(x: bounds.width - buttonWidth - 8, y: bounds.height - 34, width: buttonWidth, height: 24)
        hideButton.frame = NSRect(x: bounds.width - buttonWidth * 2 - 8, y: bounds.height - 34, width: buttonWidth, height: 24)
        let textRect = NSRect(x: 18, y: 14, width: max(20, bounds.width - 36), height: max(20, bounds.height - 46))
        sourceLabel.frame = NSRect(x: textRect.minX, y: textRect.midY - 2, width: textRect.width, height: textRect.height / 2)
        translationLabel.frame = NSRect(x: textRect.minX, y: textRect.minY, width: textRect.width, height: textRect.height / 2)
    }

    func setText(source: String, translation: String) {
        sourceLabel.stringValue = source
        translationLabel.stringValue = translation
    }

    @objc private func hidePressed() { onHide?() }
    @objc private func closePressed() { onClose?() }
}

private final class SubtitlePanel: NSPanel, NSWindowDelegate {
    private let subtitleView: SubtitleView
    var onClosed: (() -> Void)?
    var onHidden: (() -> Void)?

    init() {
        subtitleView = SubtitleView(frame: NSRect(x: 0, y: 0, width: 760, height: 150))
        super.init(
            contentRect: NSRect(x: 0, y: 0, width: 760, height: 150),
            styleMask: [.borderless, .closable, .resizable],
            backing: .buffered,
            defer: false
        )
        isOpaque = false
        backgroundColor = .clear
        hasShadow = true
        level = .floating
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        isMovableByWindowBackground = true
        titleVisibility = .hidden
        titlebarAppearsTransparent = true
        delegate = self
        contentView = subtitleView
        subtitleView.onHide = { [weak self] in
            self?.miniaturize(nil)
            self?.onHidden?()
        }
        subtitleView.onClose = { [weak self] in self?.close() }
        center()
    }

    func update(source: String, translation: String) {
        subtitleView.setText(source: source, translation: translation)
    }

    func windowWillClose(_ notification: Notification) {
        onClosed?()
    }

    func show() {
        if isMiniaturized { deminiaturize(nil) }
        orderFrontRegardless()
    }

    func hide() {
        orderOut(nil)
    }
}

private final class CaptureController: NSObject, SCStreamOutput, SCStreamDelegate {
    private var stream: SCStream?
    private let audioQueue = DispatchQueue(label: "magpie-livesub.audio", qos: .userInitiated)
    private let converter = AudioConverter()
    private var requestedTargetLanguage: String?

    func start(options: StartOptions, panel: SubtitlePanel) {
        guard stream == nil else {
            outputSink.error("Capture is already running", code: "already_running")
            return
        }
        requestedTargetLanguage = options.targetLanguage
        outputSink.status("permission_check", [
            "screenRecording": "checking",
            "systemAudio": "checking",
            "sampleRate": 24_000,
            "channels": 1,
            "targetLanguage": options.targetLanguage ?? ""
        ])
        Task { @MainActor [weak self, weak panel] in
            guard let self, let panel else { return }
            do {
                let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
                guard let display = self.selectDisplay(from: content.displays) else {
                    outputSink.error("No on-screen display is available. Grant Screen Recording permission in System Settings and try again.", code: "screen_recording_permission")
                    return
                }
                let filter = SCContentFilter(display: display, excludingApplications: [], exceptingWindows: [])
                let configuration = SCStreamConfiguration()
                configuration.capturesAudio = true
                configuration.excludesCurrentProcessAudio = false
                // ScreenCaptureKit can emit the requested Realtime format directly.
                // AVAudioConverter remains in the output path for OS/device formats that differ.
                configuration.sampleRate = 24_000
                configuration.channelCount = 1
                configuration.queueDepth = 5
                configuration.width = 2
                configuration.height = 2
                let newStream = SCStream(filter: filter, configuration: configuration, delegate: self)
                try newStream.addStreamOutput(self, type: .audio, sampleHandlerQueue: self.audioQueue)
                self.stream = newStream
                outputSink.status("starting", ["screenRecording": "granted", "systemAudio": "requested"])
                try await newStream.startCapture()
                outputSink.send(["type": "ready", "sampleRate": 24_000, "channels": 1])
                outputSink.status("running", ["screenRecording": "granted", "systemAudio": "granted"])
                panel.show()
            } catch {
                self.stream = nil
                outputSink.error("ScreenCaptureKit could not start system audio capture: \(error.localizedDescription)", code: "capture_start_failed")
                outputSink.status("stopped", ["screenRecording": "unknown", "systemAudio": "unavailable"])
            }
        }
    }

    func stop(exitAfterStop: Bool = false) {
        guard let stream else {
            outputSink.status("stopped")
            if exitAfterStop { NSApp.terminate(nil) }
            return
        }
        self.stream = nil
        outputSink.status("stopping")
        Task { @MainActor in
            do { try await stream.stopCapture() } catch { outputSink.error("Stopping capture failed: \(error.localizedDescription)", code: "capture_stop_failed") }
            outputSink.status("stopped")
            if exitAfterStop { NSApp.terminate(nil) }
        }
    }

    func shutdown() {
        stop(exitAfterStop: true)
    }

    func updateSubtitle(source: String, translation: String, panel: SubtitlePanel) {
        panel.update(source: source, translation: translation)
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .audio, CMSampleBufferDataIsReady(sampleBuffer), let pcm = converter.convert(sampleBuffer: sampleBuffer) else {
            if type == .audio { outputSink.error("Could not convert system audio to PCM16 24 kHz mono", code: "audio_conversion_failed") }
            return
        }
        outputSink.send([
            "type": "audio",
            "sampleRate": 24_000,
            "channels": 1,
            "pcm16": pcm.base64EncodedString()
        ])
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        self.stream = nil
        outputSink.error("System audio stream stopped: \(error.localizedDescription)", code: "capture_stopped")
        outputSink.status("stopped", ["systemAudio": "unavailable"])
    }

    private func selectDisplay(from displays: [SCDisplay]) -> SCDisplay? {
        let mainDisplayID = NSScreen.main?.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? CGDirectDisplayID
        if let mainDisplayID { return displays.first(where: { $0.displayID == mainDisplayID }) ?? displays.first }
        return displays.first
    }
}

private final class AppDelegate: NSObject, NSApplicationDelegate {
    private let capture = CaptureController()
    private var panel: SubtitlePanel?
    private var shuttingDown = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        let newPanel = SubtitlePanel()
        newPanel.onClosed = { [weak self] in
            guard let self, !self.shuttingDown else { return }
            outputSink.status("closed")
            self.panel?.hide()
        }
        newPanel.onHidden = { outputSink.status("hidden") }
        panel = newPanel
        outputSink.status("idle", ["screenRecording": "unknown", "systemAudio": "unknown"])
    }

    func handle(command object: [String: Any]) {
        guard let command = object["command"] as? String ?? object["type"] as? String else {
            outputSink.error("Command must contain a string command field", code: "invalid_command")
            return
        }
        switch command {
        case "start":
            guard let options = StartOptions(object: object), let panel else {
                outputSink.error("start requires positive sampleRate and channels", code: "invalid_start")
                return
            }
            capture.start(options: options, panel: panel)
        case "subtitle":
            let source = object["source"] as? String ?? ""
            let translation = object["translation"] as? String ?? ""
            panel?.update(source: source, translation: translation)
        case "stop":
            capture.stop()
        case "show":
            panel?.show()
            outputSink.status("visible")
        case "hide":
            panel?.hide()
            outputSink.status("hidden")
        case "close":
            panel?.close()
            outputSink.status("closed")
        default:
            outputSink.error("Unknown command \(command)", code: "unknown_command")
        }
    }

    func shutdown() {
        guard !shuttingDown else { return }
        shuttingDown = true
        capture.shutdown()
    }
}

private func readCommands(for delegate: AppDelegate) {
    DispatchQueue.global(qos: .utility).async {
        while let line = readLine() {
            let data = Data(line.utf8)
            guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                outputSink.error("stdin line is not valid JSON", code: "invalid_json")
                continue
            }
            DispatchQueue.main.async { delegate.handle(command: object) }
        }
        DispatchQueue.main.async { delegate.shutdown() }
    }
}

private let application = NSApplication.shared
private let applicationDelegate = AppDelegate()
application.delegate = applicationDelegate
signal(SIGTERM, SIG_IGN)
signal(SIGINT, SIG_IGN)
let terminationSource = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
terminationSource.setEventHandler { applicationDelegate.shutdown() }
terminationSource.resume()
let interruptSource = DispatchSource.makeSignalSource(signal: SIGINT, queue: .main)
interruptSource.setEventHandler { applicationDelegate.shutdown() }
interruptSource.resume()
readCommands(for: applicationDelegate)
application.run()
