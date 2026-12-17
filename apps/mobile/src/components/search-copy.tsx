import React from 'react';
import { Platform } from 'react-native';
import { useApp } from '../lib/store';
import { searchCopyAccessibilityLanguage, searchResultTextRuns } from '../lib/search-presentation';
import { Txt } from './ui';

export function SearchCopy({
  children,
  size,
  weight,
  tone,
  numberOfLines,
  style,
  accessibilityRole,
  accessibilityLanguage,
}: {
  children: string;
  size: number;
  weight?: 'regular' | 'medium' | 'bold';
  tone?: 'text' | 'muted' | 'brand';
  numberOfLines?: number;
  style?: React.ComponentProps<typeof Txt>['style'];
  accessibilityRole?: React.ComponentProps<typeof Txt>['accessibilityRole'];
  accessibilityLanguage?: React.ComponentProps<typeof Txt>['accessibilityLanguage'];
}) {
  const { rtl, state } = useApp();
  const language = accessibilityLanguage ?? searchCopyAccessibilityLanguage(children, state.language);
  const runs = searchResultTextRuns(rtl, children);
  // Merchant copy can stay Arabic in English UI; preserve room for its upper dots.
  const arabicContent = /[\u0600-\u06FF\u0750-\u077F\u0870-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/.test(children);
  const leading = { lineHeight: Math.round(size * (rtl || arabicContent ? 1.65 : 1.45)) };
  if (runs.every(run => !run.isolate)) {
    return (
      <Txt size={size} weight={weight} tone={tone} numberOfLines={numberOfLines} style={[leading, style]} accessibilityRole={accessibilityRole} accessibilityLanguage={language}>
        {children}
      </Txt>
    );
  }
  // unicodeBidi is a CSS property; native receives only writingDirection.
  const isolateStyle = Platform.OS === 'web'
    ? { writingDirection: 'ltr' as const, unicodeBidi: 'isolate' as const }
    : { writingDirection: 'ltr' as const };
  return (
    <Txt size={size} weight={weight} tone={tone} numberOfLines={numberOfLines} style={[leading, style]} accessibilityRole={accessibilityRole} accessibilityLanguage={language}>
      {runs.map((run, index) => run.isolate
        ? <Txt key={index} size={size} weight={weight} tone={tone} style={[leading, isolateStyle]} accessibilityLanguage={accessibilityLanguage ?? searchCopyAccessibilityLanguage(run.text, state.language)}>{run.text}</Txt>
        : run.text)}
    </Txt>
  );
}
