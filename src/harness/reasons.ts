export const harnessUnverifiedReasons = [
  'invalid_arguments', 'missing_turn_id', 'missing_stamped_text', 'invalid_turn_text',
  'history_unavailable', 'turn_id_mismatch', 'stamped_text_mismatch', 'stale_turn',
  'superseded_turn', 'ambiguous_turn', 'unknown_source', 'unknown_draft', 'unknown_work',
  'invalid_binding', 'unconfirmed_reply', 'conflicting_revision',
] as const;

export type HarnessUnverifiedReason = typeof harnessUnverifiedReasons[number];
