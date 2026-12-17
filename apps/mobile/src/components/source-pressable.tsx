import React from 'react';
import { Link } from 'expo-router';
import { Platform, Pressable, type PressableProps } from 'react-native';
import { sanitizeUrl } from '../lib/domain';

type SourcePressableProps = PressableProps & {
  sourceUrl?: string;
  beforeSourceOpen?: () => boolean;
};
type AnchorSlotProps = {
  pressableProps: PressableProps;
  href?: string;
  role?: PressableProps['role'];
  target?: string;
  rel?: string;
  onClick?: React.ComponentProps<typeof Link>['onPress'];
};

// Link's Slot must receive a forwarding child, not the app's prop-filtering Button.
// Keep the style callback outside Slot's style merge, and bridge its public web
// target/rel props to the hrefAttrs expected by React Native Web's View host.
const AnchorPressable = React.forwardRef<React.ComponentRef<typeof Pressable>, AnchorSlotProps>(
  function AnchorPressable({ pressableProps, href, role, target, rel, onClick }, ref) {
    const webProps = { href, hrefAttrs: { target, rel } };
    return (
      <Pressable
        {...pressableProps}
        {...webProps}
        ref={ref}
        role={role ?? 'link'}
        accessibilityRole="link"
        onPress={onClick}
        style={pressableProps.style}
      />
    );
  },
);

function externalHref(raw: string): `https://${string}` | `http://${string}` | undefined {
  const safe = sanitizeUrl(raw);
  if (safe?.startsWith('https://')) return `https://${safe.slice(8)}`;
  if (safe?.startsWith('http://')) return `http://${safe.slice(7)}`;
  return undefined;
}

/** Native and invalid-link actions keep their existing guarded onPress behavior. */
export function SourcePressable({ sourceUrl, beforeSourceOpen, ...pressableProps }: SourcePressableProps) {
  const href = Platform.OS === 'web' && sourceUrl && !pressableProps.disabled
    ? externalHref(sourceUrl) : undefined;
  if (!href) return <Pressable {...pressableProps} />;
  return (
    <Link
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onPress={beforeSourceOpen ? (event) => {
        if (!beforeSourceOpen()) event.preventDefault();
      } : undefined}
      asChild
    >
      <AnchorPressable pressableProps={pressableProps} />
    </Link>
  );
}
