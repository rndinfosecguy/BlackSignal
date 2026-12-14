export const MAX_INDICATOR_CHIPS = 20

export function indicatorLimitError(
  indicators?: { type: string; value: string }[],
): string | null {
  const count = indicators?.length || 0
  if (count <= MAX_INDICATOR_CHIPS) return null
  return (
    `This saved search has ${count} indicators. ` +
    `At most ${MAX_INDICATOR_CHIPS} can be applied.`
  )
}

export function savedSearchApplyError(filters: {
  hasSecrets?: boolean
  indicators?: { type: string; value: string }[]
}): string | null {
  const indicatorMessage = indicatorLimitError(filters.indicators)
  if (indicatorMessage) return indicatorMessage
  if (filters.hasSecrets === false) {
    return (
      'This saved search filters for pastes without secrets. ' +
      'The Pastes view cannot apply that filter yet.'
    )
  }
  return null
}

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
