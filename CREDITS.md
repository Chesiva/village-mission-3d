# Credits

## 2022 Toyota Hilux

- **Title:** 2022 Toyota Hilux
- **Author:** BHP3D — https://sketchfab.com/BHP3D
- **Source:** https://sketchfab.com/3d-models/2022-toyota-hilux-82bd37c5065040098fb0b86e07fcb959
- **License:** CC Attribution 4.0 International (CC BY 4.0) — http://creativecommons.org/licenses/by/4.0/
  - Requirement: the author must be credited. Commercial use is allowed.
- **Author's own credits (from the model description):** "Modding Beast: model, textures etc. And BHP3D (Me): exporting, small edits etc."
- **Author's usage note (from the model description):** "NoAI: This model may not be used in datasets for, in the development of, or as inputs to generative AI programs."
- **Downloaded:** 2026-12-16, directly from the Sketchfab Download API (`/v3/models/82bd37c5065040098fb0b86e07fcb959/download`).

## Files in this project

| File | Description |
| --- | --- |
| `raw_models/2022_toyota_hilux_source.zip` | Original source archive downloaded from Sketchfab (GTA SA mod archive + textures). |
| `raw_models/2022_toyota_hilux_sketchfab.glb` | Sketchfab's GLB conversion of the same model, used as the working input. |
| `public/models/hilux_ready.glb` | Optimized game-ready derivative: centered at origin, wheels on ground (Y=0), front facing -Z, 5.3 m length, wheels/doors/tailgate split with pivots, 44,000 triangles, textures max 1024 px, Draco compression. |

## Changes made for this project

- Rescaled to 5.30 m length, centered on X/Y, wheels placed on the ground plane.
- Separated parts: `wheel_fl`, `wheel_fr`, `wheel_rl`, `wheel_rr`, `door_fl`, `door_fr`, `door_rl`, `door_rr`, `tailgate`, and `body`.
- Decimated from 982,533 to 44,000 triangles and re-encoded textures to JPEG/PNG (max 1024 px) with Draco mesh compression.
- No Sketchfab API token is stored in any project file.
