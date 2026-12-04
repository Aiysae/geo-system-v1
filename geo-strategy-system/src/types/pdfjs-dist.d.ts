declare module "pdfjs-dist/build/pdf.mjs" {
  export const GlobalWorkerOptions: {
    workerSrc: string
  }

  export function getDocument(source: unknown): {
    promise: Promise<{
      numPages: number
      getPage(pageNumber: number): Promise<{
        getViewport(options: { scale: number }): { width: number; height: number }
        render(options: { canvasContext: CanvasRenderingContext2D; viewport: unknown }): { promise: Promise<void> }
      }>
    }>
  }
}

declare module "pdfjs-dist/build/pdf.min.mjs" {
  export * from "pdfjs-dist"
}

declare module "pdfjs-dist/legacy/build/pdf.min.mjs" {
  export * from "pdfjs-dist"
}

declare module "pdfjs-dist/legacy/build/pdf.worker.min.mjs"
