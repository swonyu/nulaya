import React, { useState } from 'react';
import { AccessibilityInfo, Image, Modal, PanResponder, Platform, Pressable, View, useWindowDimensions } from 'react-native';
import { productImageUrls, type Product } from '../lib/domain';
import { gallerySwipeIndex } from '../lib/product-detail-evidence';
import { useApp } from '../lib/store';
import { ProductImage, productTitle } from './product';
import { Button, Icon, IconButton, PageHeader, Row, Screen, Txt } from './ui';

/** Only the source's declared images. The gallery does not infer a selected variant. */
export function ProductGallery({ product, fallbackAction, overlayAction }: { product: Product; fallbackAction?: React.ReactNode; overlayAction?: React.ReactNode }) {
  const urls = productImageUrls(product);
  // A source refresh that replaces/removes images must never reopen an old modal later.
  return <GalleryContent key={JSON.stringify(urls)} product={product} urls={urls} fallbackAction={fallbackAction} overlayAction={overlayAction} />;
}

function GalleryContent({ product, urls, fallbackAction, overlayAction }: { product: Product; urls: string[]; fallbackAction?: React.ReactNode; overlayAction?: React.ReactNode }) {
  const { t, rtl, state, theme } = useApp();
  const { height } = useWindowDimensions();
  const [selected, setSelected] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [failedThumbnails, setFailedThumbnails] = useState<string[]>([]);
  const [failedImages, setFailedImages] = useState<string[]>([]);
  const index = Math.min(selected, Math.max(0, urls.length - 1));
  const current = { ...product, imageUrl: urls[index] };
  const imageUnavailable = !urls.length || failedImages.includes(urls[index]);
  const imageFailed = (url: string) => setFailedImages(previous => previous.includes(url) ? previous : [...previous, url]);
  const imageRetried = (url: string) => setFailedImages(previous => previous.filter(failed => failed !== url));
  const number = (value: number) => new Intl.NumberFormat(state.language === 'ar' ? 'ar-SA' : 'en-SA').format(value);
  const caption = urls.length
    ? t('صورة ' + number(index + 1) + ' من ' + number(urls.length) + ' · من المتجر',
      'Image ' + number(index + 1) + ' of ' + number(urls.length) + ' · from the shop')
    : '';
  const imageLabel = productTitle(product, state.language) + (caption ? ' · ' + caption : '');
  const sourceNote = t(
    'صور يعرضها المتجر. تأكدي من اللون والتفاصيل للخيار الذي ستشترينه.',
    'Images supplied by the shop. Confirm the colour and details for the option you will buy.',
  );
  const selectImage = (next: number) => {
    if (next === index || next < 0 || next >= urls.length) return;
    setSelected(next);
    if (Platform.OS === 'ios') {
      AccessibilityInfo.announceForAccessibility(
        t('صورة ' + number(next + 1) + ' من ' + number(urls.length),
          'Image ' + number(next + 1) + ' of ' + number(urls.length)),
      );
    }
  };
  const swipe = PanResponder.create({
    // Modal claims unhandled touch starts, so waiting for movement cannot reach
    // this child. Claim single-touch starts here; still yield to vertical scroll.
    onStartShouldSetPanResponder: (_, gesture) => expanded && urls.length > 1 && gesture.numberActiveTouches === 1,
    onMoveShouldSetPanResponder: (_, gesture) => gesture.numberActiveTouches === 1 &&
      gallerySwipeIndex(index, urls.length, rtl, gesture.dx, gesture.dy) !== index,
    onPanResponderRelease: (_, gesture) =>
      selectImage(gallerySwipeIndex(index, urls.length, rtl, gesture.dx, gesture.dy)),
    onPanResponderTerminationRequest: () => true,
  });
  const thumbnails = () => urls.length > 1 ? (
    <Row style={{ flexWrap: 'wrap', alignItems: 'stretch', gap: 8 }}>
      {urls.map((url, position) => (
        <Pressable
          key={url}
          accessibilityRole="button"
          accessibilityLabel={t('اعرضي الصورة ' + number(position + 1) + ' من ' + number(urls.length),
            'Show image ' + number(position + 1) + ' of ' + number(urls.length))}
          accessibilityLanguage={state.language === 'ar' ? 'ar-SA' : 'en'}
          accessibilityState={Platform.OS === 'web' ? undefined : { selected: position === index }}
          {...(Platform.OS === 'web' ? { 'aria-pressed': position === index } : {})}
          onPress={() => {
            selectImage(position);
            setFailedThumbnails(previous => previous.filter(failed => failed !== url));
          }}
          style={({ pressed }) => ({
            width: 70, minHeight: 96, padding: 4, gap: 3, borderRadius: 12,
            borderWidth: 2, borderColor: position === index ? theme.brand : theme.border,
            backgroundColor: theme.inset, alignItems: 'center', opacity: pressed ? 0.75 : 1,
          })}
        >
          <View
            style={{ width: 58, height: 64, alignItems: 'center', justifyContent: 'center' }}
            {...(Platform.OS === 'web' ? { 'aria-hidden': true } : {
              accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants' as const,
            })}
          >
            {failedThumbnails.includes(url) ? <Icon name="Leaf" size={22} color={theme.muted} /> : (
              <Image
                source={{ uri: url }}
                resizeMode="contain"
                accessible={false}
                style={{ width: 58, height: 64 }}
                onError={() => setFailedThumbnails(previous => previous.includes(url) ? previous : [...previous, url])}
              />
            )}
          </View>
          <Txt size={12} weight={position === index ? 'bold' : 'regular'} tone={position === index ? 'brand' : 'muted'}>
            {number(position + 1)}
          </Txt>
        </Pressable>
      ))}
    </Row>
  ) : null;
  const controls = (inline = false) => (
    <View style={{ gap: 10 }}>
      <Row style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
        <Txt size={12} tone="muted" style={{ flexShrink: 1 }} accessibilityLiveRegion="polite">{caption}</Txt>
        {inline && !imageUnavailable ? (
          <Button variant="ghost" label={t('عرض الصورة كاملة', 'View full image')}
            style={{ minHeight: 48, paddingHorizontal: 0 }} onPress={() => setExpanded(true)} />
        ) : null}
        {urls.length > 1 ? (
          <Row>
            <IconButton
              name={rtl ? 'ChevronRight' : 'ChevronLeft'}
              label={t('الصورة السابقة', 'Previous image')}
              disabled={index === 0}
              onPress={() => selectImage(index - 1)}
            />
            <IconButton
              name={rtl ? 'ChevronLeft' : 'ChevronRight'}
              label={t('الصورة التالية', 'Next image')}
              disabled={index === urls.length - 1}
              onPress={() => selectImage(index + 1)}
            />
          </Row>
        ) : null}
      </Row>
      {thumbnails()}
    </View>
  );

  return (
    <View style={{ gap: 8 }}>
      <View testID="product-gallery-image" style={{ position: 'relative' }} {...swipe.panHandlers}>
        <ProductImage product={current} height={330} fallbackHeight={170} retryable label={imageLabel}
          onImageFailure={imageFailed} onImageRetry={imageRetried} onImageLoad={imageRetried} />
        {overlayAction ? <View style={{ position: 'absolute', top: 12, left: rtl ? 12 : undefined, right: rtl ? undefined : 12 }}>
          {overlayAction}
        </View> : null}
      </View>
      {imageUnavailable ? fallbackAction : null}
      {urls.length ? (
        <>
          {controls(true)}
          <Txt size={12} tone="muted">{t('صورة المتجر؛ راجعي لون الخيار وتفاصيله.', 'Shop photo; confirm the selected colour and details.')}</Txt>
        </>
      ) : null}
      <Modal
        visible={expanded && urls.length > 0}
        animationType="fade"
        presentationStyle="fullScreen"
        onRequestClose={() => setExpanded(false)}
      >
        <Screen>
          <PageHeader
            back={false}
            title={t('صور القطعة', 'Product images')}
            action={<IconButton name="X" label={t('إغلاق الصور', 'Close images')} onPress={() => setExpanded(false)} />}
          />
          <View testID="product-gallery-expanded-image" {...swipe.panHandlers}>
            <ProductImage product={current} height={Math.max(240, Math.min(800, height * 0.65))} fallbackHeight={170} retryable label={imageLabel}
              onImageFailure={imageFailed} onImageRetry={imageRetried} onImageLoad={imageRetried} />
          </View>
          {imageUnavailable ? fallbackAction : null}
          {controls()}
          <Txt size={12} tone="muted">{sourceNote}</Txt>
        </Screen>
      </Modal>
    </View>
  );
}
