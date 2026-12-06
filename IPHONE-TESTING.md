# BLK Users — Physical iPhone Test Checklist (Safari + Brave)

Test device: actual iPhone, iOS Safari and Brave. LAN staff URL:
`https://<current-PC-IP>:3300/staff` (check `ipconfig` — the hotspot IP
rotates; restart `npm run dev:lan:win` to regenerate certs if needed).
Record PASS / FAIL / NOT TESTED for every line. Do not mark desktop
browser results as device results.

## 0. Setup
- [ ] Install `certs/blk-rootCA.pem` profile; enable full trust.
- [ ] Staff URL loads with no certificate warning.
- [ ] Firewall rules allow the iPhone (ports 3300/3220/8000).

## 1. Access & face workflows
| # | Test | Safari | Brave |
|---|---|---|---|
| 1.1 | HTTPS page loads, no mixed-content warnings | | |
| 1.2 | Language selector applies all 6 languages; persists after reload | | |
| 1.3 | Register staff: name validation, 3 face captures, retake | | |
| 1.4 | Face registration completes; record saved | | |
| 1.5 | Camera + mic permission prompts appear only on user action | | |
| 1.6 | Start → selfie verification with front camera | | |
| 1.7 | Failed face match does NOT start a task | | |
| 1.8 | Successful match → location explainer appears BEFORE native location prompt | | |
| 1.9 | Continue & Enable Location → native prompt → task starts | | |

## 2. Task & timer
| # | Test | Safari | Brave |
|---|---|---|---|
| 2.1 | HH:MM:SS timer visible, one line, no clipping (360–414 px widths) | | |
| 2.2 | Timer keeps running across navigation, language change, reload | | |
| 2.3 | Timer independent of media recording | | |

## 3. Photo capture
| # | Test | Safari | Brave |
|---|---|---|---|
| 3.1 | Capture multiple photos; each confirm/save works | | |
| 3.2 | Upload completes (Saving… indicator → disappears) | | |
| 3.3 | Gallery shows thumbnails + count | | |
| 3.4 | Tap photo → fullscreen viewer, correct aspect ratio, no crop | | |
| 3.5 | Pinch zoom + pan; double-tap zoom; prev/next; close | | |
| 3.6 | Delete one photo (confirm dialog); others unaffected | | |

## 4. Video recording
| # | Test | Safari | Brave |
|---|---|---|---|
| 4.1 | Rear camera live preview; record start/stop with timer | | |
| 4.2 | Saved video appears in gallery with duration | | |
| 4.3 | Playback with audio works to the end | | |
| 4.4 | Second video does not overwrite the first | | |
| 4.5 | Delete with confirmation works | | |

## 5. Audio recording & playback
| # | Test | Safari | Brave |
|---|---|---|---|
| 5.1 | Record, pause, resume, stop, save | | |
| 5.2 | **Audible playback through the entire clip** (previous iOS fix) | | |
| 5.3 | Pause/resume during playback; restart; progress bar | | |
| 5.4 | Multiple independent recordings; delete one, others intact | | |
| 5.5 | Rapid pause/resume/stop taps — no InvalidStateError | | |

## 6. Background processing & admin
| # | Test | Safari | Brave |
|---|---|---|---|
| 6.1 | Complete task; close browser; admin shows pending/processing audio | | |
| 6.2 | Admin: transcription views (Original/EN/AR) populate | | |
| 6.3 | AI report EN/AR sections render; Arabic RTL correct | | |
| 6.4 | Results persist after admin page refresh | | |
| 6.5 | Failed job shows Retry; retry completes | | |

## 7. Environment & recovery
| # | Test | Safari | Brave |
|---|---|---|---|
| 7.1 | Background the browser mid-task; reopen — session and timer intact | | |
| 7.2 | Network drop mid-upload → retry recovers or clear error | | |
| 7.3 | No console errors / unexpected native prompts during normal flow | | |

## Result legend
PASS = verified on the physical device. FAIL = reproduce and fix.
NOT TESTED = record explicitly; do not count as passing.
