export const MAX_INDICATOR_CHIPS = 20

export type PivotChip =
  | { kind: 'source'; value: string }
  | { kind: 'content_type'; value: string }
  | { kind: 'secret_type'; value: string }
  | { kind: 'indicator'; type: string; value: string }

export function pivotKey(chip: PivotChip): string {
  if (chip.kind === 'indicator') {
    return `indicator:${chip.type}:${chip.value}`
  }
  return `${chip.kind}:${chip.value}`
}

export function pivotLabel(chip: PivotChip): string {
  if (chip.kind === 'source') return `Source: ${chip.value}`
  if (chip.kind === 'content_type') return `Type: ${chip.value}`
  if (chip.kind === 'secret_type') return `Secret: ${chip.value}`
  return `[${chip.type}] ${chip.value}`
}
