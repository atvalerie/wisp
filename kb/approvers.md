---
anchors: [src/core/pairing.ts#Pairing.mayApprove, src/core/device-admin.ts#deviceRequest, src/core/devices.ts#DeviceStore.add, src/core/handler.ts#coreInfoFor]
date: 2026-12-26
---
# Approver devices may manage devices, the local socket always may

A stored device has `approver`. Only a local connection or an approver may list, approve, reject,
revoke or rename devices, or make tickets. Others get `forbidden`. Only the core's machine grants
or changes the flag: from a device, `approver: true` on `approve_device` or `create_ticket`, and
any `approver` on `set_device`, are `forbidden`. A remote approver adds plain devices and
invites (kb/owner-devices.md). It
may revoke any device, other approvers and itself included. Approving a key that is already
paired, by key, code or ticket and from any peer, changes nothing and answers `already_paired`
with the stored name and flag. Revoking closes the device's connections at once.
`core_info.remote.address` and `addresses`, the machine's own, go to the core's machine and
approvers only, filtered with the profiles in `coreInfoFor`. A plain device cannot introduce.
**Why:** a laptop can add the owner's phone without the core's machine, and a lost or misused
approver phone cannot leave a second approver behind that outlives its own revocation.
**Rules out:** guarding a device against revoking itself: the local socket is always a way back in.
