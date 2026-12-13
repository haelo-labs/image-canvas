import { CapsuleGeometry, CylinderGeometry, SphereGeometry, TorusGeometry, Vector3 } from 'three'
import type { Components } from './components.ts'

type Point = [number, number, number]
export type Rider = 'hood' | 'jacket' | 'bun' | 'cap' | 'helmet' | 'scooter' | 'gray' | 'puffer'

// The frame and rider share one local coordinate system (+Z forward,
// axle spacing 1 m). The hands, saddle, pedals and wheels stay together
// when the user picks any part, including in the low-detail motion mesh.
export function cyclist(style: Rider, { solid, cube, pane, clay, stone, dark, anchor, segments }: Components) {
  const scooter = style === 'helmet' || style === 'scooter'
  const coat = style === 'hood' || style === 'puffer' ? clay : style === 'jacket' || style === 'bun' ? dark : stone
  const n = Math.min(20, segments(8))
  const ball = new SphereGeometry(0.5, 2 * n, n)
  const tube = new CylinderGeometry(1, 1, 1, n)
  const sleeve = new CapsuleGeometry(0.5, 1, Math.ceil(n / 3), 2 * n)
  function bar(a: Point, b: Point, radius: number, material = stone, soft = false) {
    const axis = new Vector3(...b).sub(new Vector3(...a))
    const [x, y, z] = axis.clone().multiplyScalar(0.5).add(new Vector3(...a)).toArray()
    const length = axis.length()
    const mesh = soft
      ? solid(sleeve, x, y, z, radius * 2, length / 2 + radius, radius * 2, material)
      : solid(tube, x, y, z, radius, length, radius, material)
    mesh.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), axis.normalize())
  }
  const r = scooter ? 0.21 : 0.28
  const tyre = scooter ? 0.047 : 0.022
  const wheel = new TorusGeometry(r - tyre, tyre, n, n * 4)
  const rim = new TorusGeometry(r - 2 * tyre, 0.011, n, n * 4)
  for (const z of [-0.5, 0.5]) {
    const name = z > 0 ? 'wheelFront' : 'wheelRear'
    anchor(name + 'LeftContact', 0, 0, z)
    solid(wheel, 0, r, z, 1, 1, 1, dark).rotation.y = Math.PI / 2
    solid(rim, 0, r, z, 1, 1, 1).rotation.y = Math.PI / 2
    const radius = scooter ? 0.12 : 0.032
    solid(tube, 0, r, z, radius, 0.12, radius, stone).rotation.z = Math.PI / 2
    if (!scooter) {
      for (let i = 0; i < 10; ++i) {
        const a = i * Math.PI / 10
        const dy = (r - 2 * tyre) * Math.sin(a), dz = (r - 2 * tyre) * Math.cos(a)
        bar([0, r + dy, z + dz], [0, r - dy, z - dz], 0.003)
      }
    }
    for (const side of [-1, 1])
      bar([side * 0.052, r, z], [0, 0.65, z > 0 ? 0.39 : -0.21], 0.022, clay)
  }
  if (scooter) {
    solid(cube, 0, 0.23, 0, 0.34, 0.087, 0.97, dark)
    solid(ball, 0, 0.44, -0.33, 0.48, 0.55, 0.84, stone)
    solid(cube, 0, 0.68, -0.34, 0.36, 0.13, 0.74, dark)
    solid(cube, 0, 0.53, -0.73, 0.27, 0.1, 0.038)
    solid(cube, 0, 0.34, -0.69, 0.18, 0.14, 0.02)
    solid(cube, 0, 0.53, 0.41, 0.4, 0.61, 0.14, stone).rotation.x = -0.1
    solid(ball, 0, 0.92, 0.4, 0.28, 0.18, 0.2)
  } else {
    bar([0, r, -0.5], [0, r, -0.075], 0.024, clay)
    bar([0, r, -0.075], [0, 0.78, -0.25], 0.03, clay)
    bar([0, r, -0.075], [0, 0.39, 0.43], 0.035, clay)
    solid(ball, 0, 0.78, -0.238, 0.21, 0.074, 0.29, dark)
    solid(tube, 0, r, -0.075, 0.09, 0.075, 0.09, dark).rotation.z = Math.PI / 2
    // Open wire basket, with a solid base and two rails on each face.
    solid(pane, 0, 0.618, 0.555, 0.33, 0.018, 0.26)
    for (const side of [-1, 1]) {
      for (const h of [0.71, 0.81]) {
        solid(pane, side * 0.16, h, 0.555, 0.013, 0.017, 0.26)
        solid(pane, 0, h, 0.555 + side * 0.125, 0.33, 0.017, 0.013)
      }
      for (let j = -2; j <= 2; j++) {
        solid(pane, j * 0.08, 0.715, 0.555 + side * 0.125, 0.014, 0.196, 0.014)
        solid(pane, side * 0.16, 0.715, 0.555 + j * 0.048, 0.014, 0.196, 0.014)
      }
    }
  }
  bar([0, 0.43, 0.427], [0, 0.984, 0.34], 0.026, dark)
  bar([-0.3, 0.984, 0.34], [0.3, 0.984, 0.34], 0.019, dark)
  if (style === 'scooter') return

  const hip = scooter ? 0.805 : 0.875
  const lean = style === 'jacket' || style === 'cap' ? 0.15 : style === 'hood' ? 0 : 0.08
  const shoulder = hip + 0.42, neckZ = -0.25 + lean
  const headY = shoulder + 0.185, headZ = neckZ + (style === 'hood' ? 0 : 0.035)
  anchor('head', 0, headY, headZ)
  anchor('pelvis', 0, hip, -0.25)
  solid(ball, 0, hip, -0.25, 0.38, 0.24, 0.32, stone)
  solid(ball, 0, hip + 0.202, -0.25 + lean / 2, 0.47, 0.64, 0.331, coat).rotation.x = lean / 0.42
  solid(ball, 0, hip + 0.095, -0.25 + lean / 4, 0.445, 0.345, 0.32, coat)
  solid(ball, 0, shoulder + 0.077, neckZ, 0.13, 0.22, 0.14)
  solid(ball, 0, headY, headZ, 0.205, 0.256, 0.235)
  solid(ball, 0, headY - 0.02, headZ + 0.11, 0.04, 0.05, 0.035)
  const helmet = style === 'helmet' ? 1.22 : 1
  solid(ball, 0, headY + 0.045, headZ - 0.023, 0.221 * helmet, 0.19 * helmet, 0.25 * helmet, dark)
  if (style === 'cap' || style === 'puffer' || style === 'gray')
    solid(ball, 0, headY + 0.037, headZ + 0.091, 0.198, 0.034, 0.24, dark)
  if (style === 'cap')
    solid(ball, 0, headY - 0.09, headZ - 0.129, 0.249, 0.366, 0.137, dark).rotation.x = 0.21
  if (style === 'bun') solid(ball, 0, headY - 0.008, headZ - 0.154, 0.136, 0.14, 0.12, dark)
  if (style === 'hood' || style === 'jacket')
    solid(ball, 0, shoulder - 0.008, neckZ - 0.126, 0.396, 0.231, 0.22, dark).rotation.x = 0.57

  for (const side of [-1, 1]) {
    const elbow: Point = [side * 0.282, 1.055, neckZ + 0.226]
    const hand: Point = [side * 0.259, 0.996, 0.34]
    bar([side * 0.173, shoulder - 0.043, neckZ], elbow, 0.076, coat, true)
    bar(elbow, hand, 0.059, coat, true)
    solid(ball, ...hand, 0.077, 0.087, 0.103)
    const raised = !scooter && side === (style === 'cap' || style === 'bun' ? -1 : 1)
    const knee: Point = [side * 0.144, raised ? 0.797 : 0.513, raised ? 0.144 : -0.007]
    const ankle: Point = [side * (raised ? 0.144 : 0.19), raised ? 0.425 : 0.087, raised ? 0.057 : -0.064]
    const pants = style === 'hood' ? clay : stone
    bar([side * 0.1, hip, -0.25], knee, 0.097, pants, true)
    bar(knee, ankle, 0.07, pants, true)
    solid(ball, ankle[0], ankle[1] - 0.033, ankle[2] + 0.064, 0.109, 0.108, 0.248, dark)
    anchor(side > 0 ? 'shoeLeft' : 'shoeRight', ankle[0], ankle[1] - 0.087, ankle[2] + 0.064)
    if (!scooter) {
      const pedal: Point = [side * 0.132, raised ? 0.33 : 0.235, raised ? 0.139 : -0.289]
      bar([0, r, -0.075], pedal, 0.013, dark)
      solid(cube, ...pedal, 0.09, 0.028, 0.076, dark)
    }
  }
}
