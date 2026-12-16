# Blockwork

A free, open-source, beginner-friendly 3D design app that runs in the browser. You build models by placing simple shapes, resizing them, and combining them. Any shape can become a **hole**, so grouping it with solids cuts it out. When you're done, export an **STL** file for 3D printing.

There is no build step and no server code. It's three static files plus a few libraries loaded from a CDN, so it can be hosted for free on **GitHub Pages**.

## Features

- **79 shapes** in a searchable palette with collapsible sections:
  - **Basic shapes**: box, cylinder, sphere, half sphere, cone, pyramid, polygon, wedge, tube, torus, roof, round roof, frustum, paraboloid, capsule, egg, ellipsoid, ring, elbow/arc, pie slice, the four dice solids (tetrahedron, octahedron, dodecahedron, icosahedron) and a gem
  - **Symbols**: star, heart, arrow, plus, crescent moon, lightning bolt, cloud, speech bubble, checkmark, shield, badge/seal, puzzle piece, rounded rectangle, rounded polygon
  - **Text & drawing**: 3D text in 20 fonts, scribble
  - **Mechanical parts**: gear, rack gear, threaded bolt and nut, spring, hinge leaf, snap-fit hook, peg and peg hole, pipe elbow and T-joint, knob, stairs, honeycomb panel
  - **Library & maker**: keychain tag, bookmark, sign stand, bookend, **Braille** plate, **QR code**, **lithophane** (from a photo), **cookie cutter**, **stamp**
  - **Lake Forest Library**: a ready-made model of the library building (see below)
  - **Ornaments**: 13 seasonal templates with hanging loops, plus a button that adds a loop to any design
  - **Holes**: box hole, cylinder hole, peg hole
- **Text**: type a message (Enter for a new line), choose from 20 fonts (classic, bold, stencil, script and pixel styles) and set the line alignment
- **Rounded (fillet) and chamfered (bevel) edges** in exact millimetres on boxes, cylinders, polygons, tubes, wedges, gears, stars, hearts, text, scribbles and imported SVGs. Edges stay the same size when you resize the shape, and inside groups.
- **Shape settings** in the side panel: gear teeth and centre hole, number of sides for cylinders, cones, pyramids and polygons, star points, tube wall thickness, text
- **Scribble**: draw freehand (pen, filled shapes, eraser) and the drawing becomes a 3D shape. Use **Edit drawing** to change it later.
- **Align**: line up two or more shapes by their left, centre or right sides (and front/back, top/bottom), or space three or more evenly
- **Ruler**: click two points to measure distances; points snap to shape corners and the grid. The selected shape shows its size on screen.
- Click a shape to add it, or drag it onto the workplane or onto another shape
- Drag shapes around the workplane with grid snapping (0.1 to 10 mm)
- Move, rotate and resize handles, plus exact size, position and rotation fields in millimetres
- **Solid / Hole**: group shapes to merge solids and cut holes (true CSG, re-editable with Ungroup)
- Mirror, drop-to-workplane, duplicate, copy/paste, multi-select
- Undo / redo
- Autosaves in the browser; **Save / Open** design files (`.blockwork.json`)
- **Make menu**:
  - **Cookie cutter**: turns the selected shapes (or a quick drawing) into a cutter with a thin cutting wall and a flat rim. Size, depth, wall and rim are adjustable.
  - **Stamp**: a raised version of the selected shapes (or a drawing) on a block, mirrored automatically so it stamps the right way round
  - **Hanging loop**: adds a loop to the selected design and joins it on, turning anything into an ornament. Thirteen ready-made **seasonal ornaments** are in the palette (bauble, snowflake, tree, bell, gingerbread person, snowman, star, heart, flower, egg, pumpkin, leaf, sun), each with a loop or a hole.
  - **Coloring page**: a clean line drawing of the design to print and colour in, with a name line
  - **Blueprint**: front, top and side views plus a 3D view, with sizes in mm and a title block
  - **Turntable GIF**: a looping animation of the design spinning round, for sharing or library screens
  - **Phone preview**: a QR code that opens the design in 3D on a phone. Nothing is uploaded: the design travels inside the link.
- **Import** STL, OBJ and SVG files with the Import button or by dragging them onto the workplane. Imported models can be moved, resized, grouped with holes and exported like any other shape, and they are saved inside your project file.
- **Save / Export** menu: save the project (`.json`), export **STL** (for slicers like Cura, PrusaSlicer, Bambu Studio) or **OBJ** (for Blender and other 3D apps), all Z-up in mm, or a PNG picture. Tick *Only the selected shapes* to export part of a design.
- Keyboard shortcuts (press `?` in the app)

## Put it on GitHub Pages

1. Create a new repository on GitHub (for example `blockwork`).
2. Upload everything in this folder to the repository: `index.html`, the `css` and `js` folders, `README.md`, `LICENSE` and `.nojekyll`.
   - On the website: **Add file → Upload files**, drag the files and folders in, then **Commit changes**.
   - Or with git:
     ```bash
     git init
     git add .
     git commit -m "First version of Blockwork"
     git branch -M main
     git remote add origin https://github.com/YOUR-NAME/blockwork.git
     git push -u origin main
     ```
3. In the repository, go to **Settings → Pages**. Under **Build and deployment**, choose **Deploy from a branch**, pick `main` and `/ (root)`, then **Save**.
4. After a minute or so, the app will be live at `https://YOUR-NAME.github.io/blockwork/`.

## Run it on your own computer

Browsers won't load JavaScript modules from a file opened by double-clicking it, so start a tiny local web server in this folder:

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000. You need an internet connection, because the 3D libraries load from the jsDelivr CDN.

## How to use it

| Do this | How |
|---|---|
| Orbit / pan / zoom | Left-drag empty space / right-drag / scroll |
| Add a shape | Click it in the Shapes panel, or drag it into the scene |
| Select several | Shift+click |
| Cut a hole | Make a shape a **Hole**, position it, select it with a solid, **Group** |
| Exact sizes | Type into the W / L / H fields (mm) |
| Nudge | Arrow keys (Shift = ×10), Ctrl+↑/↓ to raise/lower |
| Handles | W = move, E = rotate, R = resize |
| Align | Select 2+ shapes, use the Align buttons in the side panel |
| Measure | Ruler button (or M), then click two points; Esc to stop |
| Draw a shape | Scribble in the Shapes panel |
| Bring in a file | Import (STL, OBJ, SVG), or drag the file onto the workplane |
| Undo / redo | Ctrl+Z / Ctrl+Y |
| Select everything | Select all button, or Ctrl+A |

Coordinates follow the usual 3D-printing convention: X is left/right, Y is front/back, and Z is up. The workplane is 200 × 200 mm.

## Project layout

```
index.html        page layout and the import map that loads the libraries
css/style.css     all styling
js/main.js        the editor: scene, selection, dragging, history, files, UI
js/shapes.js      the shape library (add your own shapes here)
js/csg.js         solid/hole combining (CSG)
js/scribble.js    the drawing dialog and the code that traces drawings into outlines
js/importers.js   reading STL, OBJ and SVG files
js/assets.js      storage for imported models inside projects
js/fonts.js       the font list for the Text shape
js/shapelib.js    the extended shape collection (symbols, mechanical parts, Braille, QR, lithophane, cookie cutter…)
js/crafts.js      outlines for cookie cutters and stamps, and shared dialog helpers
js/showcase.js    coloring pages, blueprints, turntable GIFs and phone previews
js/vendor/qrcode.js  QR code generator by Kazuhiko Arase (MIT)
fonts/            bundled open-licence fonts (each with its licence file)
assets/           the Lake Forest Library logo and the site icon
```

### Adding a new shape

In `js/shapes.js`, add an entry to `SHAPES` (label, default size in mm, colour) and a matching function in `builders` that returns any three.js `BufferGeometry`. It gets scaled to fit a 1 × 1 × 1 box automatically, and the palette thumbnail is drawn for you.

### About importing

- **STL**: read as millimetres with Z up (the usual 3D-printing setup).
- **OBJ**: read as millimetres with Y up, which is what most apps write. Files exported from Blockwork are recognised as Z up.
- **SVG**: the drawing is traced and becomes a 5 mm thick piece at the size set in the file (or 96 pixels per inch if the file doesn't say). Filled areas and lines both work; white areas are treated as background. Change H to make it thicker.
- If a model comes in tiny or huge (usually because it was made in metres or inches), it is resized to 80 mm across, and a message tells you the original size.
- Very detailed models (over 300,000 triangles) are refused; simplify them in a tool like Blender or Meshmixer first. Big models can also make a design too large for the browser's autosave, so use **Save project** to keep those.

### About rounded and chamfered edges

Pick **Edges → Rounded** or **Chamfered** in the side panel and set the size in mm. The panel shows the largest size that works for that shape: half the thickness for boxes and cylinders, less for detailed outlines like text and gears, where big bevels would make the outline cross itself.

These are true geometric fillets and chamfers on each shape's own edges. Edges that only appear after **grouping** (for example where a hole cuts through a box) stay sharp. Rounding those would need a full CAD geometry engine, which would make the app many times bigger. A good workaround is to round the edges of the pieces, including holes, before grouping them.

### Changing the branding

The logo is `assets/lake-forest-library-logo.png` and the site icon is `assets/favicon.png`. The colours are the `--accent` variables at the top of `css/style.css`.

### About the special parts

- **Bolts, nuts, springs, pegs, pipes, hinges, rack gears and Braille** are sized by their settings in millimetres (thread diameter, pitch, turns…). Their W/L/H boxes are locked so the parts stay accurate. Change the settings instead. They still turn and mirror freely, and grouping them is fine.
- **Threads** use a standard 60° profile. Common sizes: M3 = 3 mm with 0.5 pitch, M4 = 4/0.7, M5 = 5/0.8, M6 = 6/1, M8 = 8/1.25. Threads under about 6 mm are hard for most FDM printers. Nuts have a *fit gap* (0.2 mm by default); increase it if prints are too tight.
- **Braille** uses uncontracted (Grade 1) English with standard spacing: 2.5 mm between dots and 6.2 mm between cells. The side panel shows the Braille as you type. Contracted (Grade 2) Braille isn't supported.
- **QR codes** are raised on a plate. Print the code in a contrasting colour, or pause the print at the plate height and swap filament, so phones can scan it.
- **Lithophanes**: click *Lithophane* or import a photo (PNG, JPG…). The picture is reduced to at most 240 pixels across to keep it quick. Print it standing up, about 3 mm thick, and hold it in front of a light.
- **Speed**: simple shapes are as light as before. Threads, lithophanes and long text are detailed, so grouping them can take a few seconds on older computers, and the app says so when that happens. Palette pictures are drawn only when you scroll to them.

### About the Make menu

- The makers use the **selected** shapes, or the whole design if nothing is selected. Holes that aren't grouped are ignored.
- **Cookie cutters and stamps** follow the outline seen from above. A cutter's wall is 1 mm and 15 mm deep by default, with a 5 mm rim; it prints rim-down with no supports. Use a food-safe filament, keep cutters for dry dough, and wash by hand. Stamps print design-side up; lines thinner than about 1 mm may not stamp well.
- **Hanging loops** go on the back edge of flat designs and on top of tall ones. They're joined to the design as a group (ungroup to move the loop).
- **Coloring pages and blueprints** find the outlines and creases of the shapes and hide the lines that would be out of sight. Print them, or save them as a PDF from the print window, or download a picture.
- **Turntable GIFs** can be small, medium or large, slow or fast, on a light, white, library-green or dark background.
- **Phone previews** open on any phone once the app is on GitHub Pages (or another web address). A copy running only on your computer can't be reached by phones. Simple and medium designs fit in a QR code; very detailed ones give a link you can copy and email instead. Imported models, photos, cookie cutters and stamps are left out because they're too big to fit in a link. On the phone, people can spin and zoom the design, and **Edit a copy** opens it in the editor without touching anything they'd saved before.

### The Lake Forest Library model

The **Lake Forest Library** button (Library & maker) adds a souvenir-scale model of the building, made of 117 ordinary Blockwork shapes that patrons can recolour, change or build on. It has the 1931 entry pavilion with its gable, stone corners and doorway; the brick drum, octagonal stone base with corner scrolls, and dome; the reading-room range with walled courtyards and their tables and chairs; the entrance patio with bistro sets; stone benches; the end wings; and the rear additions, all on a green base with the library's name.

- Footprint and layout come from the existing floor plan in the 2025 *1931 Historic Rooms Revitalization* presentation (Vinci Hamp Architects), using the rotunda (about 31 ft across) as the ruler. Heights are estimated from photos. It's a recognisable landmark model, not an architectural survey.
- Scale: 1 ft = 0.8 mm (about 1:380). The model is 168 × 148 mm and 46 mm tall, so it fits most printers. It doesn't need grouping before printing; slicers join touching parts.
- It prints best in one colour (or paint it afterwards). The dome needs supports. The tables and chairs are a little larger than true scale so they print, but they're still small: print with a 0.4 mm nozzle or finer, or delete them. The project file is `assets/lake-forest-library.blockwork.json`.

### About the gear

The gear has simple trapezoid-style teeth, which are fine for toys and demos. For two gears to mesh, their teeth must be the same size. A gear's outside diameter in mm is *module × (teeth + 2)*, so pick one module (for example 2) and set each gear's W and L to `2 × (teeth + 2)`.

## Built with

- [three.js](https://threejs.org/) (MIT) for 3D rendering, controls and STL export
- [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) by Kazuhiko Arase (MIT) for QR codes. "QR Code" is a registered trademark of DENSO WAVE INCORPORATED.
- [three-bvh-csg](https://github.com/gkjohnson/three-bvh-csg) and [three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh) (MIT) for combining shapes and holes
- Fonts: Helvetiker, Optimer, Gentilis and Droid ship with three.js; Archivo Black, Bebas Neue, Fredoka, Saira Stencil One, Bangers, Lobster, Pacifico and Press Start 2P (SIL Open Font License) and Permanent Marker (Apache License 2.0) are from [Google Fonts](https://github.com/google/fonts), with their licences in `fonts/`

Blockwork is an independent project. It is not affiliated with Autodesk or Tinkercad.

## License

The code is MIT licensed. See [LICENSE](LICENSE). The Lake Forest Library logo belongs to Lake Forest Library and isn't covered by that licence. The fonts keep their own licences, which are in the `fonts` folder.
