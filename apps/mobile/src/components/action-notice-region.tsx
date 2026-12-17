import React from 'react';
import { View } from 'react-native';

type ActionNoticeRegionProps = {
  testID: string;
  hasMessage: boolean;
  children: React.ReactNode;
};

/** Native hosts and the existing focused announcement channel stay unchanged. */
export function ActionNoticeRegion({ testID, hasMessage, children }: ActionNoticeRegionProps) {
  return (
    <View
      testID={testID}
      accessibilityLiveRegion="polite"
      style={!hasMessage ? { position: 'absolute', width: 0, height: 0, overflow: 'hidden' } : undefined}
    >
      {children}
    </View>
  );
}
