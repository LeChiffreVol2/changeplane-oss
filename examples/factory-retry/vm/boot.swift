import Foundation
import Virtualization

final class Runner: NSObject, VZVirtualMachineDelegate {
    var machine: VZVirtualMachine!
    var stopping = false
    let trigger = DispatchSource.makeSignalSource(signal: SIGUSR1, queue: .main)
    func guestDidStop(_ virtualMachine: VZVirtualMachine) { if !stopping { exit(0) } }
    func virtualMachine(_ virtualMachine: VZVirtualMachine, didStopWithError error: Error) {
        print("VZ failed: \(error)");exit(2)
    }
    func boot() throws {
        let file = try FileManager.default.attributesOfItem(atPath: "state.raw")
        guard file[.type] as? FileAttributeType == .typeRegular, file[.size] as? Int == 32 * 1024 * 1024,
              file[.referenceCount] as? Int == 1, file[.ownerAccountID] as? Int == Int(getuid()),
              file[.posixPermissions] as? Int == 0o600 else { exit(2) }
        let conf = VZVirtualMachineConfiguration()
        conf.cpuCount = 2
        conf.memorySize = 512 * 1024 * 1024
        let loader = VZLinuxBootLoader(kernelURL: URL(fileURLWithPath: "/Applications/Docker.app/Contents/Resources/linuxkit/kernel"))
        loader.commandLine = "console=hvc0 loglevel=0 root=/dev/vdb rootfstype=iso9660 ro init=/init panic=0"
        conf.bootLoader = loader
        let port = VZVirtioConsoleDeviceSerialPortConfiguration()
        port.attachment = VZFileHandleSerialPortAttachment(fileHandleForReading: .standardInput, fileHandleForWriting: .standardOutput)
        conf.serialPorts = [port]
        conf.entropyDevices = [VZVirtioEntropyDeviceConfiguration()]
        let disk = try VZDiskImageStorageDeviceAttachment(url: URL(fileURLWithPath: "state.raw"), readOnly: false, cachingMode: .uncached, synchronizationMode: .full)
        let root = try VZDiskImageStorageDeviceAttachment(url: URL(fileURLWithPath: "boot.iso"), readOnly: true)
        conf.storageDevices = [VZVirtioBlockDeviceConfiguration(attachment: disk), VZVirtioBlockDeviceConfiguration(attachment: root)]
        try conf.validate()
        machine = VZVirtualMachine(configuration: conf)
        machine.delegate = self
        signal(SIGUSR1, SIG_IGN)
        trigger.setEventHandler { [unowned self] in
            guard !self.stopping, self.machine.canStop else { exit(2) }
            self.stopping = true
            // Hard stop, without notifying the guest OS or asking it to sync.
            self.machine.stop { error in
                guard error == nil, self.machine.state == .stopped else { exit(2) }
                exit(86)
            }
        }
        trigger.resume()
        machine.start { result in
            if case .failure(let error) = result { print("Start failed \(error)");exit(2) }
        }
    }
}
let runner = Runner()
do {
    try runner.boot()
    DispatchQueue.main.asyncAfter(deadline: .now()+300) { print("VM timeout"); exit(3) }
    dispatchMain()
} catch { print("VM configuration error \(error)"); exit(2) }
