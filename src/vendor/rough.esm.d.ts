type Point = [number, number]

export type Options = {
  seed?: number; roughness?: number; strokeWidth?: number; stroke?: string; fill?: string
  fillStyle?: string; hachureGap?: number; fillWeight?: number; strokeLineDash?: number[]
  preserveVertices?: boolean; fixedDecimalPlaceDigits?: number
}

type RoughSVG = {
  rectangle(x: number, y: number, width: number, height: number, options?: Options): SVGGElement
  ellipse(x: number, y: number, width: number, height: number, options?: Options): SVGGElement
  polygon(points: Point[], options?: Options): SVGGElement
  linearPath(points: Point[], options?: Options): SVGGElement
  path(data: string, options?: Options): SVGGElement
}

declare const rough: { svg(element: SVGSVGElement): RoughSVG }
export default rough
