function object(name: string, kind: string, box: number[], distance: number, thickness: number, yaw = 0, count = 1) {
  return { name, kind, box, distance, thickness, yaw, count, joints: [], parts: [] }
}

export const fixture = {
  horizon: 450,
  focal: 1000,
  objects: [
    object('Walker', 'walking', [493, 620, 956, 722], 40, 65, -32),
    object('Seated visitor', 'seated', [617, 168, 809, 261], 240, 80, 40),
    object('Tower', 'pagoda', [66, 325, 675, 682], 560, 68, 25, 3),
    object('Stone steps', 'stairs', [663, 92, 817, 306], 218, 71, 0, 5),
    object('Rail', 'fence', [588, 310, 715, 886], 395, 4),
    object('Left pine', 'conifer', [317, 30, 661, 191], 680, 88),
    object('Right pine', 'conifer', [216, 802, 646, 990], 781, 78),
    object('Foothills', 'terrain', [312, 0, 626, 663], 900, 31),
    object('Hill', 'terrain', [396, 579, 618, 1000], 974, 39),
  ],
}
