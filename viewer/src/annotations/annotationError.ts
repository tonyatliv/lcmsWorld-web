/**
 * The error class for "this file is not an identification file the viewer can use".
 * A module of its own so annotations/diann.ts can throw it without importing
 * annotations/parse.ts, which imports diann.ts (PLAN_FRAGMENTS R2).
 */
export class AnnotationError extends Error {}
