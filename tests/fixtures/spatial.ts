function object(
  name: string,
  kind: string,
  box: number[],
  depthCm: number,
  thickness: number,
  yaw = 0,
  count = 1,
  axis = 0,
) {
  return { name, kind, box, depthCm, thickness, yaw, count, axis, ridge: [], joints: [], parts: [] }
}

export const fixture = {
  horizon: 450,
  focal: 1000,
  focusCm: 615,
  headings: [0],
  objects: [
    object('Walker', 'walking', [493, 620, 956, 722], 316, 65, -32),
    object('Seated visitor', 'seated', [617, 168, 809, 261], 391, 80, 40),
    object('Tower', 'pagoda', [66, 325, 675, 682], 690, 68, 25, 3, 1),
    object('Stone steps', 'stairs', [663, 92, 817, 306], 436, 71, 0, 5, 1),
    object('Rail', 'fence', [588, 310, 715, 886], 604, 4, 0, 1, 1),
    object('Left pine', 'conifer', [317, 30, 661, 191], 758, 88),
    object('Right pine', 'conifer', [216, 802, 646, 990], 816, 78),
    object('Foothills', 'terrain', [312, 0, 626, 663], 930, 31),
    object('Hill', 'terrain', [396, 579, 618, 1000], 952, 39),
  ],
}

// Independently estimated surface depths, painted back to front.
export function paintDepth(ctx: CanvasRenderingContext2D) {
  const { width, height } = ctx.canvas
  const colors = ['#80ff00', '#00ff80', '#0000ff', '#00ffff', '#0080ff', '#0000ff', '#0000ff', '#8000ff', '#8000ff']
  ctx.fillStyle = 'white'
  ctx.fillRect(0, 0, width, height)
  for (const i of [8, 7, 6, 5, 2, 4, 3, 1, 0]) {
    const [top, left, bottom, right] = fixture.objects[i].box
    ctx.fillStyle = colors[i]
    ctx.fillRect(
      (left * width) / 1000,
      (top * height) / 1000,
      ((right - left) * width) / 1000,
      ((bottom - top) * height) / 1000,
    )
  }
}
