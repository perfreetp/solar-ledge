// 年代耕作制度版本预设
import type { EraPreset } from './types';

export const ERAS: EraPreset[] = [
  {
    id: 'era-1958',
    year: '1958',
    name: '传统人力梯田',
    desc: '小农人力耕作：等高线间距密、丘块小而碎，田埂窄而高，埂坡陡。',
    contourInterval: 1.05,
    plotSpacing: 13,
    ridgeWidth: 0.55,
    ridgeHeight: 0.5,
    bermRatio: 1.35,
    ridgeColor: 0x8a6b42,
    blockPalette: [0x7fa650, 0x9db85a, 0xb7c96b, 0x6f9a48, 0xc9b45c, 0x8fae57],
    accent: '#b58a4a',
  },
  {
    id: 'era-1985',
    year: '1985',
    name: '集体化条田',
    desc: '集体统一整治：等高距加大、丘块规整成条，田埂加宽可走牛车。',
    contourInterval: 1.75,
    plotSpacing: 26,
    ridgeWidth: 0.95,
    ridgeHeight: 0.72,
    bermRatio: 1.1,
    ridgeColor: 0x7d5f3c,
    blockPalette: [0x6f9e4e, 0x88b05a, 0xa9c46a, 0x5f9247, 0xd0b968, 0x93b563],
    accent: '#3f8f5b',
  },
  {
    id: 'era-2024',
    year: '2024',
    name: '现代高标准农田',
    desc: '机械化耕作：大地块、宽埂机耕道、缓埂坡，灌排体系标准化。',
    contourInterval: 2.6,
    plotSpacing: 44,
    ridgeWidth: 1.5,
    ridgeHeight: 0.85,
    bermRatio: 0.9,
    ridgeColor: 0x6e5638,
    blockPalette: [0x5f9448, 0x77a852, 0x8fb85e, 0x4f8440, 0xc2b25e, 0x6fa055],
    accent: '#2f7fd0',
  },
];

export function getEra(id: string): EraPreset {
  return ERAS.find((e) => e.id === id) ?? ERAS[1];
}
