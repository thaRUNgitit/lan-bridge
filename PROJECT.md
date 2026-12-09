# Local LAN AirDrop & Clipboard Bridge

## Overview

A local web application hosted on **Node.js + Express** (bound to `0.0.0.0:3000`) that enables instant file sharing and real-time clipboard/link synchronization across any phone or laptop on the same Wi-Fi network or mobile hotspot—completely offline, with no internet connection required.

---

## Planned Milestones

### Issue #1: LAN IPv4 Detection + Terminal QR Code + Basic Mobile Landing Page
- Detect the host machine's local LAN IPv4 address.
- Render a scannable QR code in the terminal pointing to `http://<LAN_IP>:3000`.
- Serve a basic, mobile-friendly landing page over Express.

### Issue #2: Real-Time WebSocket Clipboard / Link Sync
- Integrate WebSockets for bi-directional, real-time text/clipboard and URL synchronization between connected devices.

### Issue #3: Multer Disk-Based File Upload / Download
- Use `multer` with disk storage to handle file uploads into `uploads/` and expose endpoints for listing and downloading shared files.

### Issue #4: 4-Digit PIN Guard + 1-Hour Auto-Cleanup
- Add a 4-digit PIN gate to restrict unauthorized access on shared networks.
- Implement automatic cleanup of uploaded files older than 1 hour.

---

## Strict Development Rule

> **Always explain the architecture and trade-offs and wait for explicit user approval before writing any code.**
