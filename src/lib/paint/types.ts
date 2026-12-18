export type Point = { x: number; y: number };
export type Rect = Point & { width: number; height: number };
export type RegionNote = { rect: Rect; text: string };
export type DrawCommand =
  | {kind:'line'|'arrow'|'rect'|'ellipse'|'triangle';x1:number;y1:number;x2:number;y2:number;stroke:string;width:number;fill?:string}
  | {kind:'path';points:Point[];stroke:string;width:number}
  | {kind:'text';x:number;y:number;text:string;size:number;color:string};
export type DrawingFrame={scope:Rect;image:string;imageWidth:number;imageHeight:number;notes:RegionNote[];revision:number};
export type DrawingDetail={frame:DrawingFrame;region:Rect};
export type Tool = 'pencil' | 'brush' | 'eraser' | 'fill' | 'picker' | 'line' | 'rect' | 'ellipse' | 'triangle' | 'arrow' | 'select' | 'text' | 'pan';
export type PaintState = { ready: boolean; width: number; height: number; canUndo: boolean; canRedo: boolean; selection: Rect | null; revision?:number };
export interface PaintApi {
  state(): PaintState;
  undo(): void;
  redo(): void;
  selectionPNG(): string;
  captureDrawing(scope:'selection'|'viewport',detail?:DrawingDetail): DrawingFrame|null;
  captureDrawingDraft(frame:DrawingFrame,commands:DrawCommand[]): DrawingFrame|null;
  previewDrawing(frame:DrawingFrame,commands:DrawCommand[]): boolean;
  clearDrawingPreview(): void;
  applyDrawing(frame:DrawingFrame,commands:DrawCommand[]): boolean;
  selectionText(): string;
  selectionNotes(): RegionNote[];
  crop(): void;
  deleteSelection(): void;
  copy(): Promise<void>;
  cut(): Promise<void>;
  paste(): Promise<boolean|null>;
  pasteLocal(onlyUnsynced?: boolean): boolean;
  pasteImage(file: Blob, fromClipboard?: boolean): Promise<void>;
  resize(width: number,height: number,scale?: boolean): void;
  rotate(degrees: 90 | -90 | 180): void;
  flip(axis: 'horizontal' | 'vertical'): void;
  importFile(file: Blob, asLayer?: boolean): Promise<boolean>;
  insertDiagram(file: Blob): Promise<boolean>;
  exportImage(type?: string, quality?: number): Promise<Blob>;
  newImage(width?: number, height?: number): void;
  selectAll(): void;
  clearSelection(): void;
  loadExample(): void;
}
