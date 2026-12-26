"""Rebuild the welcome mark with Python 3, Pillow (WebP) and Blender 5.

Run python3 scripts/art/ratchet.py. Set BLENDER to select a Blender executable.
Use --preview for the resting pose under build/ratchet-blender, or --icons
to render just the shortcut illustrations.
"""

import math
import os
from pathlib import Path
import shutil
import subprocess
import sys


ROOT = Path(__file__).resolve().parents[2]
FRAMES = ROOT / "build" / "ratchet-blender"
SIZE = 256
STEPS = 42
TAU = math.tau


def build(preview, icons_only):
    from PIL import Image

    blender = os.getenv("BLENDER") or shutil.which("blender") or "/Applications/Blender.app/Contents/MacOS/Blender"
    FRAMES.mkdir(parents=True, exist_ok=True)
    command = [blender, "--background", "--factory-startup", "--offline-mode", "-noaudio", "--threads", "2",
               "--python-exit-code", "1", "--python", str(Path(__file__).resolve()), "--", "--render"]
    subprocess.run(command + (["--preview"] if preview else []) + (["--icons"] if icons_only else []), check=True)
    if preview:
        return
    for name in ICONS:
        with Image.open(FRAMES / f"{name}.png") as image:
            icon = image.convert("RGBA").resize((128, 128), Image.Resampling.BICUBIC)
            icon.save(ROOT / f"web/ratchet-{name}.webp", quality=92, method=4)
    if icons_only:
        return
    encode_rotor()


def encode_rotor():
    from PIL import Image

    frames = []
    for frame in range(STEPS):
        with Image.open(FRAMES / f"{frame:02}.png") as image:
            pixels = image.convert("RGBA").resize((SIZE, SIZE), Image.Resampling.BICUBIC)
            if frame == 0:
                pixels.save(ROOT / "web/ratchet-3d.webp", quality=94, method=4)
            # Quantize coverage at the silhouette, leaving the full colour image intact.
            pixels.putalpha(pixels.getchannel("A").point(lambda a: round(a / 17) * 17))
            frames.append(pixels)
    # Return to the exact original render and hold it after a single cycle.
    frames[0].save(ROOT / "web/ratchet-turn.webp", save_all=True, append_images=frames[1:] + frames[:1],
                   duration=45, loop=1, quality=69, method=4, minimize_size=True)


def material(name, color, metal, rough, coat=0):
    surface = bpy.data.materials.new(name)
    if not surface.node_tree:
        surface.use_nodes = True
    inputs = surface.node_tree.nodes.get("Principled BSDF").inputs
    inputs["Base Color"].default_value = (*color, 1)
    inputs["Metallic"].default_value = metal
    inputs["Roughness"].default_value = rough
    inputs["Coat Weight"].default_value = coat
    inputs["Coat Roughness"].default_value = .18
    return surface


def ring(radius, sides=96, hexagon=False):
    points = []
    for i in range(sides):
        a = i * TAU / sides
        r = radius
        if hexagon:
            # Constant apothem on each flat, points at 30, 90, ... degrees.
            r *= math.cos(TAU / 12) / math.cos((a + TAU / 12) % (TAU / 6) - TAU / 12)
        points.append((r * math.cos(a), r * math.sin(a)))
    return points


def component(name, profile, finish, bevel):
    """Sweep a radial section around the hub, joining contours of unequal resolution."""
    vertices, faces, loops = [], [], []
    for contour, z in profile:
        loops.append(list(range(len(vertices), len(vertices) + len(contour))))
        vertices.extend((x, y, z) for x, y in contour)
    for outer, inner in zip(loops, loops[1:] + loops[:1]):
        count = min(len(outer), len(inner))
        assert len(outer) % count == len(inner) % count == 0
        a, b = len(outer) // count, len(inner) // count
        for i in range(count):
            edge = [outer[n % len(outer)] for n in range(i * a, (i + 1) * a + 1)]
            back = [inner[n % len(inner)] for n in range(i * b, (i + 1) * b + 1)]
            faces.append(edge + back[::-1])
    return geometry(name, vertices, faces, finish, bevel)


def geometry(name, vertices, faces, finish, bevel):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(vertices, [], faces)
    mesh.materials.append(finish)
    mesh.update()
    for face in mesh.polygons:
        face.use_smooth = True
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    obj.parent = rotor
    if bevel:
        edge = obj.modifiers.new("Machined radius", "BEVEL")
        edge.width = bevel
        edge.use_clamp_overlap = False
        edge.limit_method = "ANGLE"
        edge.angle_limit = math.radians(18)
        edge.segments = 6
        edge.harden_normals = True
        normal = obj.modifiers.new("Keep flats planar", "WEIGHTED_NORMAL")
        normal.weight = 80
    return obj


def plate(name, outer, inner, bottom, top, finish, bevel):
    return component(name, [(outer, bottom), (outer, top), (inner, top), (inner, bottom)], finish, bevel)


def model():
    orange = material("Vermilion enamel", (1.0, .175, .025), .38, .28, .42)
    steel = material("Brushed steel", (.62, .68, .75), .89, .25, .08)
    graphite = material("Anodized graphite", (.044, .051, .067), .70, .29, .12)
    black = material("Recess", (.008, .011, .018), .38, .36)

    # Same six teeth, shoulders and valleys as web/mark.svg, centred on its socket.
    outline = [(13, 1), (19, 1), (20, 5), (23, 6), (27, 5), (30, 10), (27, 13),
               (27, 18), (30, 21), (27, 26), (23, 25), (20, 27), (19, 31), (13, 31),
               (12, 27), (9, 25), (5, 26), (2, 21), (5, 18), (5, 13), (2, 10), (5, 5),
               (9, 6), (12, 5)]
    teeth = [(x - 16, 16 - y) for x, y in outline]
    teeth.sort(key=lambda point: math.atan2(point[1], point[0]) % TAU)
    # Offset the first loop to align the inner contour with the first valley.
    inside = ring(8.7)
    inside = inside[4:] + inside[:4]

    def layer(name, scale, low, high, finish, radius):
        plate(name, [(x * scale, y * scale) for x, y in teeth], inside, low, high, finish, radius)

    layer("Back shell", .99, -2.95, -1.32, orange, .47)
    layer("Spacer", .968, -1.34, -.28, graphite, .19)
    layer("Shim", .985, -.76, -.49, steel, .08)
    layer("Cover", 1, -.29, 2.71, orange, .72)
    plate("Hub seat", ring(8.71), ring(6.32, hexagon=True), -2.88, 2.67, graphite, .17)
    plate("Bearing rim", ring(8.51), ring(8.17), 2.54, 2.78, steel, .07)
    plate("Shoulder", ring(8.06), ring(7.13, hexagon=True), 2.56, 2.94, graphite, .13)
    plate("Drive", ring(7.18, hexagon=True), ring(6.53, hexagon=True), -2.75, 2.97, steel, .19)

    for n in range(6):
        angle = TAU * (n / 6 + 1 / 12)
        x, y = 12.35 * math.cos(angle), 12.35 * math.sin(angle)
        bpy.ops.mesh.primitive_cylinder_add(vertices=36, radius=.6, depth=.1, location=(x, y, 2.71))
        recess = bpy.context.active_object
        recess.parent = rotor
        recess.data.materials.append(black)
        for obj in (
            plate("Bolt seat", ring(.98, 36), ring(.51, 36), 2.61, 2.76, black, .065),
            plate("Cap screw", ring(.8, 36), ring(.46, 36, True), 2.70, 2.91, steel, .055),
        ):
            obj.location = (x, y, 0)
            obj.rotation_euler.z = angle


def solid(name, points, depth, finish, bevel, xyz=(0, 0, 0)):
    """Extrude a counterclockwise silhouette, keeping its sides perpendicular."""
    count = len(points)
    verts = [(x, y, z) for z in (-depth / 2, depth / 2) for x, y in points]
    faces = [list(reversed(range(count))), list(range(count, 2 * count))]
    for i in range(count):
        j = (i + 1) % count
        faces.append((i, j, j + count, i + count))
    obj = geometry(name, verts, faces, finish, bevel)
    obj.location = xyz
    return obj


def block(name, w, h, depth, xyz, finish, bevel, radius=0):
    a, b = w / 2, h / 2
    points = []
    for i, (x, y) in enumerate(((1, 1), (-1, 1), (-1, -1), (1, -1))):
        if not radius:
            points.append((x * a, y * b))
            continue
        for step in range(10):
            angle = TAU / 4 * (i + step / 9)
            points.append((x * (a - radius) + radius * math.cos(angle),
                           y * (b - radius) + radius * math.sin(angle)))
    return solid(name, points, depth, finish, bevel, xyz)


def line(start, end, size, z, finish):
    x, y = start
    dx, dy = end[0] - x, end[1] - y
    bar = block("Stroke", math.hypot(dx, dy), size, .65, (x + dx / 2, y + dy / 2, z), finish, .21)
    bar.rotation_euler.z = math.atan2(dy, dx)


def ruler():
    brass = material("Saffron", (1, .41, .042), .24, .33, .24)
    block("Machined edge", 31.5, 11.6, 2.4, (0, 0, -1.15), steel, .62)
    block("Rule", 31.6, 11.1, 2.2, (0, .35, .89), brass, .56)
    block("Heel", 5.3, 11.85, 4.85, (-13.38, .08, -.1), orange, .74)
    solid("Eyelet", ring(1.63, 48), .49, steel, .18, (-13.4, .4, 2.37))
    solid("Eye", ring(1.07, 48), .4, graphite, .14, (-13.4, .4, 2.53))
    for n in range(11):
        length = 6.35 if n % 2 == 0 else 3.2
        block("Graduation", 1.15, length, .46, (-8.8 + n * 2.22, 5.5 - length / 2, 1.96),
              graphite, .16)
    return -23, -10, 36


def clock():
    mint = material("Mint porcelain", (.62, .91, .86), .04, .32)
    for sign in (-1, 1):
        leg = block("Foot", 2.8, 6, 3.4, (sign * 6.6, -12.15, -1), graphite, .95)
        leg.rotation_euler.z = sign * .5
        stem = block("Mount", 2.25, 6, 3.2, (sign * 7.1, 8, -1.2), steel, .75)
        stem.rotation_euler.z = -sign * .69
        bell = block("Bell", 9.85, 5.9, 6.2, (sign * 9.2, 10.1, -1.2), orange, 2.32)
        bell.rotation_euler.z = -sign * .65
        rim = block("Bell skirt", 10.5, 1.45, 6.75, (sign * 7.92, 8.44, -1.2), graphite, .61)
        rim.rotation_euler.z = -sign * .65
    solid("Case", ring(11.9), 6.1, orange, .85, (0, -1.44, -.52))
    solid("Bezel", ring(10.47), .95, graphite, .36, (0, -1.44, 2.57))
    solid("Dial", ring(9.61), .98, mint, .36, (0, -1.44, 2.76))
    for n in range(4):
        a = n * TAU / 4
        solid("Hour", ring(.78, 24), .42, graphite, .1,
              (8 * math.cos(a), -1.44 + 8 * math.sin(a), 3.22))
    line((0, -1.44), (-4.65, 1.46), 2, 3.51, graphite)
    line((0, -1.44), (5, 4.05), 1.8, 3.51, graphite)
    solid("Pin", ring(1.48, 36), 1.2, orange, .34, (0, -1.44, 3.76))
    return -15, -18, -7


def folder():
    blue = material("Blue divider", (.15, .55, .91), .17, .33)
    gold = material("Apricot lacquer", (1, .375, .036), .25, .31, .29)
    rear = [(-14.35, -11), (14.35, -11), (14.35, 8.4), (-1.6, 8.4), (-4.8, 12.35), (-14.35, 12.35)]
    solid("Index", rear, 2.3, orange, 1.02, (0, 0, -2.52))
    block("Divider", 26, 19.8, 1.45, (0, 1.2, -.56), blue, .63)
    block("Letter", 25.7, 18, 1.3, (0, .35, 1), porcelain, .55)
    face = [(-14.35, -11.2), (14.35, -11.2), (14.35, 6.9), (3.4, 6.9), (-.5, 4), (-14.35, 4)]
    panel = solid("Flap", face, 2.6, gold, 1.15, (0, 0, 3.4))
    panel.rotation_euler.x = .085
    label = block("Label", 7.8, 2.45, .54, (-7.15, -.31, 4.78), porcelain, .2, 1.15)
    label.rotation_euler.x = .085
    return -16, -24, -6


def terminal():
    navy = material("Midnight blue", (.024, .053, .111), .31, .32, .25)
    block("Switch", 27.1, 24, 4.9, (0, 0, -2.4), graphite, 1.15, 4)
    block("Trim", 27.3, 24.2, 2.9, (0, 0, -1.03), orange, .91, 4.12)
    block("Keycap", 26.65, 23.45, 5.8, (0, 0, 2.04), navy, 2.48, 4.32)
    arrow = [(-9, -4.7), (-6.89, -6.86), (.4, 0), (-6.89, 6.86), (-9, 4.7), (-4.13, 0)]
    solid("Prompt", arrow, .96, porcelain, .31, (0, 0, 5.06))
    block("Caret", 8.2, 3.1, .96, (4.72, -4.98, 5.06), orange, .32)
    return -22, -9, -7


ICONS = {"ruler": ruler, "clock": clock, "folder": folder, "terminal": terminal}


def softbox(name, xyz, width, height, power, color):
    light = bpy.data.lights.new(name, "AREA")
    light.shape = "RECTANGLE"
    light.size = width
    light.size_y = height
    light.energy = power
    light.color = color
    box = bpy.data.objects.new(name, light)
    box.location = xyz
    box.rotation_euler = (-box.location).to_track_quat("-Z", "Y").to_euler()
    bpy.context.collection.objects.link(box)


def studio(scene):
    data = bpy.data.cameras.new("Orthographic")
    data.type = "ORTHO"
    data.ortho_scale = 34.7
    scene.camera = bpy.data.objects.new("Camera", data)
    scene.camera.location.z = 65
    bpy.context.collection.objects.link(scene.camera)
    scene.world = bpy.data.worlds.new("Studio")
    scene.world.color = (.23, .26, .34)
    softbox("Warm key", (-24, 28, 38), 36, 16, 28500, (1, .91, .80))
    softbox("Cool edge", (25, 16, -9), 10, 28, 9800, (.77, .87, 1))
    softbox("Rake", (32, -10, 23), 12, 25, 8200, (1, .87, .78))
    softbox("Lower bounce", (-8, -31, 14), 28, 6, 6200, (1, .78, .65))
    softbox("White strip", (-34, 3, -9), 7, 37, 12500, (.86, .94, 1))


def pose(time):
    # A short preload, a single turn about the shaft and a damped stop.
    def ease(start, end):
        t = min(1, max(0, (time - start) / (end - start)))
        return t * t * (3 - 2 * t)

    turn = 11 * ease(0, .14) - 379 * ease(.14, .82) + 8 * ease(.82, 1)
    pitch = -18 + 34 * ease(.08, .45) - 37 * ease(.45, .85) + 3 * ease(.85, 1)
    yaw = -25 - 17 * ease(0, .24) + 58 * ease(.24, .65) - 41 * ease(.65, 1)
    rotor.rotation_mode = "ZXY"
    rotor.rotation_euler = tuple(math.radians(v) for v in (pitch, yaw, turn - 8))


def render(preview, icons_only):
    global rotor, orange, graphite, steel, porcelain
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 18
    scene.cycles.max_bounces = 4
    scene.cycles.use_denoising = True
    scene.cycles.use_adaptive_sampling = False
    scene.render.threads_mode = "FIXED"
    scene.render.threads = 2
    scene.render.resolution_x = scene.render.resolution_y = 384
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = True
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.use_persistent_data = True
    scene.view_settings.view_transform = "Khronos PBR Neutral"
    studio(scene)
    rotor = bpy.data.objects.new("Shaft", None)
    bpy.context.collection.objects.link(rotor)
    if not icons_only:
        model()
        for frame in range(1 if preview else STEPS):
            pose(frame / STEPS)
            scene.render.filepath = str(FRAMES / f"{frame:02}.png")
            bpy.ops.render.render(write_still=True)
    if preview:
        return
    orange = material("Orange shell", (1, .19, .035), .24, .31, .23)
    graphite = material("Ink", (.019, .027, .044), .43, .32)
    porcelain = material("Porcelain", (.96, .96, .94), .04, .31)
    steel = material("Nickel", (.63, .71, .76), .78, .3)
    scene.render.resolution_x = scene.render.resolution_y = 256
    for name, create in ICONS.items():
        for obj in rotor.children:
            obj.hide_render = True
        rotor.rotation_mode = "ZXY"
        rotor.rotation_euler = tuple(math.radians(v) for v in create())
        scene.render.filepath = str(FRAMES / f"{name}.png")
        bpy.ops.render.render(write_still=True)


if __name__ == "__main__":
    if "--render" in sys.argv:
        import bpy
        render("--preview" in sys.argv, "--icons" in sys.argv)
    else:
        build("--preview" in sys.argv, "--icons" in sys.argv)
