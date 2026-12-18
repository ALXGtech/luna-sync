export type TrailerEntry = { key: string; value: string }
export type TrailerRecord = { id: number; fmt: number; size: number; offset: number; fileOffset: number }
export type TrailerIndex = { totalSize: number; trailerStart: number; indexed: boolean; records: Map<number, TrailerRecord> }
export type ExposureTrackSummary = { count: number; minSec: number; maxSec: number; formatted: string }

export function formatShutterSeconds(sec: number): string | null
export function formatTrailerShutter(raw: number): string | null
export function parseTrailerIndex(tailInput: Uint8Array, fileBytes: number): TrailerIndex | null
export function parseExposureTrack(input: Uint8Array): ExposureTrackSummary | null
export function decodeRecord1(dataInput: Uint8Array, exposureTrack?: ExposureTrackSummary | null): TrailerEntry[]
export function trailerEntries(tailInput: Uint8Array, fileBytes: number, exposureBuf?: Uint8Array | null): TrailerEntry[]
