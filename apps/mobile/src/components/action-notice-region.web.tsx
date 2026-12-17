import React from 'react';

type ActionNoticeRegionProps = {
  testID: string;
  hasMessage: boolean;
  children: React.ReactNode;
};

/** Use native HTML attributes: RNW 0.21.4 misprojects its aria-atomic prop. */
export function ActionNoticeRegion({ testID, hasMessage, children }: ActionNoticeRegionProps) {
  return (
    <div
      data-testid={testID}
      role="status"
      aria-live="polite"
      aria-atomic="true"
      style={{
        display: 'flex', flexDirection: 'column', flexShrink: 0, alignItems: 'stretch',
        minWidth: 0, minHeight: 0, position: hasMessage ? 'relative' : 'absolute',
        ...(!hasMessage ? { width: 0, height: 0, overflow: 'hidden' } : {}),
      }}
    >
      {children}
    </div>
  );
}
