import { mix, tone } from "./mesh.mjs";

// Colors are written in sRGB. A shared roof and paint color picks out a
// landmark, its settlement, the bridge trim and the sails of the boat.
const paints = {
  meadow: {
    terrain: [0x5ead4e, 0xb7ce50, 0x75464b, 0xc88c62, 0xffe694],
    water: [0x155da4, 0x31d1cb, 0x26b0c3, 0xe6feeb],
    leaves: [0x166950, 0x39963f, 0x9dce42, 0xffb82c],
    town: [0xd54433, 0xffecb3, 0x644036],
    peak: 0xfff5db,
    landmark: "Windmill",
    tree: "oak",
  },
  alpine: {
    terrain: [0x559353, 0xb9cc73, 0x454255, 0xa49c8c, 0xf4d9ab],
    water: [0x19487e, 0x30c8cd, 0x249ebe, 0xe2ffff],
    leaves: [0x11484b, 0x19725a, 0x65b16a, 0xe68b28],
    town: [0xc14a2c, 0xffe2ad, 0x52332f],
    peak: 0xf3fcff,
    landmark: "Clock tower",
    tree: "fir",
  },
  sakura: {
    terrain: [0x5e9166, 0xa5bf62, 0x624456, 0xb8847c, 0xffdab0],
    water: [0x264789, 0x51c2cc, 0x509ec2, 0xfff5ff],
    leaves: [0xb84361, 0xf885a9, 0xffc2ce, 0xffffff],
    town: [0xb3253c, 0xffdeb9, 0x43314c],
    peak: 0xfce4f3,
    landmark: "Pagoda",
    tree: "cherry",
  },
  ember: {
    terrain: [0x813745, 0xe37735, 0x261f3a, 0x664258, 0xff9439],
    water: [0x291f48, 0xab4253, 0xf54614, 0xffe24a],
    leaves: [0x78233e, 0xe33723, 0xff792f, 0xffdb43],
    town: [0xff8621, 0xc06e53, 0x42273c],
    peak: 0xff7221,
    landmark: "Sun forge",
    tree: "crystal",
  },
  lagoon: {
    terrain: [0x55b357, 0xcddf64, 0x835346, 0xdb9d60, 0xffeda6],
    water: [0x175ebe, 0x27dcc2, 0x26caba, 0xe0ffed],
    leaves: [0x136751, 0x1f9a4f, 0x80d843, 0xffb52e],
    town: [0xef463d, 0xfff9e0, 0x714236],
    peak: 0xc6de6e,
    landmark: "Lighthouse",
    tree: "palm",
  },
  frost: {
    terrain: [0xaecee1, 0xf9fffe, 0x343a6b, 0x7687b1, 0xb9ebf9],
    water: [0x25356a, 0x7cbad7, 0x58c0e6, 0xf8ffff],
    leaves: [0x153661, 0x226088, 0x84bed7, 0xf5ffff],
    town: [0xb33e47, 0xffdf9a, 0x583445],
    peak: 0xfcffff,
    landmark: "Aurora beacon",
    tree: "fir",
  },
};

export function palette(biome, color, warmth) {
  const paint = paints[biome];
  const [grass, sun, rock, earth, sand] = paint.terrain;
  const [deep, reef, stream, foam] = paint.water;
  const [roof, wall, wood] = paint.town;
  const accent = color ? mix(roof, parseInt(color.slice(1), 16), 0.82) : roof;
  return {
    ...paint,
    biome,
    grass: tone(grass, warmth * 0.09),
    sun,
    rock,
    earth,
    sand,
    deep,
    reef,
    stream,
    foam,
    accent,
    wall,
    wood,
    path: mix(sand, earth, 0.24),
    roof: biome === "sakura" ? mix(0x213856, accent, 0.14) : accent,
  };
}
