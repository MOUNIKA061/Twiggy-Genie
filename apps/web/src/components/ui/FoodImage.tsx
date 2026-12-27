import { useState, type ImgHTMLAttributes } from 'react';
import { PLACEHOLDER_FOOD_IMAGE } from '../../lib/catalogVisuals.js';

interface FoodImageProps extends Omit<ImgHTMLAttributes<HTMLImageElement>, 'src'> {
  src: string;
  alt: string;
}

/**
 * Lazy-loaded food image with guaranteed offline SVG fallback when an external
 * illustrative image fails to load.
 */
export function FoodImage({ src, alt, loading = 'lazy', onError, ...rest }: FoodImageProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const effectiveSrc = failedSrc === src ? PLACEHOLDER_FOOD_IMAGE : src || PLACEHOLDER_FOOD_IMAGE;

  return (
    <img
      {...rest}
      src={effectiveSrc}
      alt={alt}
      loading={loading}
      decoding="async"
      onError={(e) => {
        if (effectiveSrc !== PLACEHOLDER_FOOD_IMAGE) {
          setFailedSrc(src);
        }
        onError?.(e);
      }}
    />
  );
}
