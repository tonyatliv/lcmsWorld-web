# Linked cameras

_Audience: users._

Two or more viewer windows can move together, for example to compare two replicates side
by side. (Design: `plans/PLAN_CAMERA.md` 1.1; code: `viewer/src/camera/link.ts`.)

- **View > Link cameras across windows** links every viewer window of the same site in the
  same browser, in tabs or separate windows. Each window can show a different file.
  Unticking it in any window unlinks all of them.
- While linked, moving the camera in one window moves the others to the same place in data
  units: the same m/z and retention time at the centre, the same rotation and the same
  visible m/z width.
- **Alt+drag** and **Alt+wheel** move only this window. The difference from the shared view
  is kept as this window's *offset* (for example, to shift one run in time to line up the
  chromatography); later moves in any window keep each window's offset.
- **View > Reset camera offset** sets this window's offset back to zero.
- A small label in the menu bar reads `linked` or `linked (offset)` while linked.
- Display settings (stretch, gain, colours, …) are never shared, and the link is not
  remembered across reloads.
- Limits: same browser and same site only; a private window does not link to a normal one.
  If the browser has no BroadcastChannel, the menu item is disabled.
