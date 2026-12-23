export const harnessUnverifiedReasons = [
  'invalid_arguments', 'missing_turn_id', 'missing_stamped_text', 'invalid_turn_text',
  'history_unavailable', 'turn_id_mismatch', 'stamped_text_mismatch', 'stale_turn',
  'superseded_turn', 'ambiguous_turn', 'unknown_source', 'unknown_draft', 'unknown_work',
  'invalid_binding', 'unconfirmed_reply', 'conflicting_revision',
  'arguments_not_object', 'arguments_unknown_field', 'invalid_workflow', 'invalid_status_only',
  'invalid_new_work', 'invalid_work_id', 'invalid_reply_to', 'invalid_source_id', 'invalid_draft_id',
  'status_only_missing_work', 'status_only_extra_binding', 'conflicting_source_and_draft',
  'reply_missing_work', 'conflicting_new_and_existing_work',
  'reply_task_closed', 'reply_question_mismatch', 'reply_missing_question_id', 'reply_question_unavailable',
  'reply_question_unconfirmed', 'reply_option_mismatch', 'reply_has_attachment_binding', 'reply_vote_unchanged',
  'internal_notice', 'ambiguous_notice',
] as const;

export type HarnessUnverifiedReason = typeof harnessUnverifiedReasons[number];
