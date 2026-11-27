# STUDIO BRIEF — TEXTURE ENGINE: THE SKIN OF KALUGA (ARCHIVE, 2059)

## THE WORLD (read this first)
This is the skin of a living Russian city in 2059. Every district speaks a
material language: D1 nightlife is neon on wet dark stone; D2 the Central
Reliquary is pale sacred stone and gold; D3 the Bunker Garrison is poured
concrete and steel; D4 the Industrial Railyard is brick, rust and soot;
D7 is worn housing-block plaster, patched a hundred times; D8 the quay is
salt-weathered concrete and tar; D9 the Stargate Peninsula is clean pale
composite, almost too clean; D10 Elysia is white stone, glass and gold —
the "Russia 2049" glamour, kept polished while the rest of the city peels.
Age is story: 2049 glamour underneath, 2059 wear on top. Windows live —
some lit warm, some lit cold, most dark; at night the facades breathe.
Signage surfaces stay RESERVED: blank lit panels where the city's ad
system will speak. Nothing here is a photograph; everything is drawn by
code, so the whole city skin weighs almost nothing.

## BUILDER'S NOTES (machine precision — obey exactly)
- FILE THAT COMES BACK: src/sim/textures.ts ONLY. Everything else in this
  app is reference. Do NOT modify cityBuilder.ts, mapData.ts, adAssets.ts.
- textures.ts is ADDITIVE ONLY: every existing export (createTextureLibrary
  and everything it returns) keeps its name and signature. You add new
  texture families beside the old ones; nothing is renamed or removed.
- ALL textures procedural CanvasTexture. No image files, no external URLs,
  no new dependencies. Repeating surfaces must tile seamlessly.
- DELIVER: per-district facade families for D1, D2, D3, D4, D7, D8, D9, D10
  (base wall, window grid with lit/unlit variants, ground-floor treatment,
  roofline/parapet), plus shared wear layers (grime, streaks, patching,
  peeling) that can overlay any family, plus reserved signage panels
  (blank, emissive-ready) in the sizes the ad system uses.
- The lab scene: one street, eight buildings — one per district — day and
  night states, so the families can be judged side by side.
- PROOF: stills of the lab street (day + night), a close facade still per
  district family, and a 3-line report: new texture count, estimated GPU
  memory of the full library, and the tiling method used.
