export type Point = { x: number; y: number };
export type Rect = Point & { width: number; height: number };
export type Tool = 'pencil' | 'brush' | 'eraser' | 'fill' | 'picker' | 'line' | 'rect' | 'ellipse' | 'triangle' | 'arrow' | 'select' | 'text' | 'pan';
export type PaintState = { ready: boolean; width: number; height: number; canUndo: boolean; canRedo: boolean; selection: Rect | null };
export interface PaintApi {
  state(): PaintState;
  undo(): void;
  redo(): void;
  selectionPNG(): string;
  selectionText(): string;
  crop(): void;
  deleteSelection(): void;
  copy(): Promise<void>;
  cut(): Promise<void>;
  paste(): Promise<boolean>;
  pasteLocal(onlyUnsynced?: boolean): boolean;
  pasteImage(file: Blob): Promise<void>;
  resize(width: number,height: number,scale?: boolean): void;
  rotate(degrees: 90 | -90 | 180): void;
  flip(axis: 'horizontal' | 'vertical'): void;
  importFile(file: Blob, asLayer?: boolean): Promise<void>;
  insertDiagram(file: Blob): Promise<void>;
  exportImage(type?: string, quality?: number): Promise<Blob>;
  newImage(width?: number, height?: number): void;
  selectAll(): void;
  clearSelection(): void;
  loadExample(): void;
}
