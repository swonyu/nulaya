import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Modal, Platform, View } from 'react-native';
import { useApp } from '../lib/store';
import { shareComparison } from '../lib/actions';
import { comparisonShareCopy, type ComparisonShareCopy } from '../lib/comparison-share-copy';
import { Button, Card, IconButton, Notice, PageHeader, Screen, Txt } from './ui';
import { SearchCopy } from './search-copy';
import { ActionNoticeRegion } from './action-notice-region';

type Snapshot = { copy: ComparisonShareCopy | null; epoch: number };
type Preview = Snapshot & { copy: ComparisonShareCopy };
function sameSnapshot(left: Snapshot | null, right: Snapshot | null): boolean {
  return !!left?.copy && !!right?.copy && left.epoch === right.epoch && left.copy.binding === right.copy.binding;
}

/** Local preview only; the system sheet receives exactly the reviewed plain text. */
export function ComparisonShare() {
  const { state, dataEpoch, t } = useApp();
  const failureText = t('تعذّرت مشاركة المقارنة. حاولي مجددًا.', 'The comparison could not be shared. Please try again.');
  const snapshot = useMemo<Snapshot>(() => ({
    copy: comparisonShareCopy(state), epoch: dataEpoch,
  }), [state, dataEpoch]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewInvalidated, setPreviewInvalidated] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [failed, setFailed] = useState(false);
  const current = useRef<Snapshot | null>(null);
  const activePreview = useRef<Preview | null>(null);
  const pending = useRef(false);
  useLayoutEffect(() => {
    current.current = snapshot;
    if (activePreview.current && !sameSnapshot(activePreview.current, snapshot)) {
      activePreview.current = null;
      // Returning to the old copy cannot reopen an invalidated preview.
      setPreviewInvalidated(true);
    }
    return () => { current.current = null; };
  }, [snapshot]);
  useLayoutEffect(() => () => { activePreview.current = null; }, []);

  const open = () => {
    const latest = current.current;
    if (!latest?.copy || !sameSnapshot(snapshot, latest)) return;
    const next: Preview = { copy: latest.copy, epoch: latest.epoch };
    activePreview.current = next;
    setPreview(next);
    setPreviewInvalidated(false);
    setFailed(false);
  };
  const close = () => {
    activePreview.current = null;
    setPreview(null);
    setPreviewInvalidated(false);
    setFailed(false);
    // A pending OS sheet remains guarded until its original promise settles.
  };
  const confirm = async () => {
    if (!preview || activePreview.current !== preview || !sameSnapshot(preview, current.current) || pending.current) return;
    const captured = preview;
    pending.current = true;
    setSharing(true);
    setFailed(false);
    let result: 'shared' | 'dismissed' | 'unavailable' = 'unavailable';
    try {
      result = await shareComparison(captured.copy);
    } catch {
      // Keep the same retryable behavior if a platform boundary unexpectedly rejects.
    } finally {
      pending.current = false;
      if (current.current) {
        setSharing(false);
        if (activePreview.current === captured && sameSnapshot(captured, current.current)) {
          if (result === 'unavailable') {
            setFailed(true);
            if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(failureText);
          }
          else {
            activePreview.current = null;
            setPreview(null);
            setFailed(false);
          }
        }
      }
    }
  };
  const count = state.compareIds.length;
  if (count < 2 || count > 4) return null;
  const visible = !!preview && !previewInvalidated && sameSnapshot(preview, snapshot);
  const changed = !!preview && !visible;
  return (
    <View style={{ gap: 8 }}>
      <Button testID="compare-share-preview" variant="secondary" icon="Share2"
        label={t('مشاركة المقارنة', 'Share comparison')} disabled={!snapshot.copy} loading={sharing} onPress={open} />
      {changed ? <Notice body={t('تغيّرت المقارنة. راجعي النص الجديد قبل المشاركة.', 'Your comparison changed. Review the updated text before sharing.')} /> : null}
      {!snapshot.copy ? <Notice body={t('راجعي خيارات القطع وروابط المتاجر قبل المشاركة.', 'Review the items’ options and shop links before sharing.')} /> : null}
      {visible && preview ? (
        <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={close}>
          <Screen style={{ maxWidth: 740 }} navigation={
            <PageHeader back={false} title={t('مشاركة المقارنة', 'Share comparison')}
              action={<IconButton name="X" label={t('إغلاق', 'Close')} onPress={close} />} />
          }>
            <Txt size={13} tone="muted">{t('راجعي النص قبل فتح خيارات المشاركة.', 'Review the text before opening share options.')}</Txt>
            <Card testID="comparison-share-copy">
              <SearchCopy size={14}>{preview.copy.message}</SearchCopy>
            </Card>
            <ActionNoticeRegion testID="comparison-share-notice" hasMessage={failed}>
              {failed ? <Notice body={failureText} /> : null}
            </ActionNoticeRegion>
            <Button testID="compare-share-confirm" icon="Share2" label={t('افتحي خيارات المشاركة', 'Open share options')}
              loading={sharing} onPress={confirm} />
          </Screen>
        </Modal>
      ) : null}
    </View>
  );
}
