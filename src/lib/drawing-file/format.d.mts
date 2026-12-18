import type {DrawCommand} from '../paint/types.ts'

export type DrawingFile = {version:1; width:number; height:number; background?:string|null; commands:DrawCommand[]}
export const maxDrawingFileBytes:number
export const drawingFileSchema:Readonly<Record<string, unknown>>
export function parseDrawingFile(text:string):DrawingFile
