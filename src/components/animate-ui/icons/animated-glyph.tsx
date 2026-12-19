'use client';

/** Shared Zero renderer for the adapted Animate UI path and motion data. */
import { createElement, type ElementType, type ReactElement } from 'react';
import { motion, type Variants } from 'motion/react';
import { cn } from '#zero/lib/utils';
import { IconWrapper, pathClassName, staticAnimations, useAnimateIconContext, type IconProps } from './icon';

type Part = {
  tag: 'g' | 'path' | 'line' | 'rect' | 'polygon' | 'circle';
  attrs?: Record<string, string | number | Record<string, string | number>>;
  /** A named layer animates directly unless it inherits its parent group's timing. */
  layer?: string;
  inherit?: boolean;
  children?: Part[];
};

type Shape = {
  rounded?: boolean;
  layer?: string;
  controls?: boolean;
  normalizePath?: boolean;
  parts: Part[];
};

type AnimationSet = { default: Record<string, Variants> } & Record<string, Record<string, Variants>>;

/** The factory is pure so a named import can drop every unused icon. */
export function createAnimatedGlyph<T extends AnimationSet>(name: string, animations: T, shape: Shape) {
  type Props = IconProps<Extract<keyof T, string>>;

  function Drawing({ size, className, ...props }: Props) {
    const { controls, animation } = useAnimateIconContext();
    const draw = animation === 'path' || animation === 'path-loop' ? staticAnimations[animation] : undefined;
    const layers = Object.hasOwn(animations, animation) ? animations[animation]! : animations.default;

    function renderPart(part: Part, key: number): ReactElement {
      const { tag, layer, attrs, children } = part;
      // Apply stroke animation only to actual geometry. Layer names alone
      // cannot tell us whether a transform targets a group or a path.
      const stroke = draw && tag !== 'g';
      const Tag: ElementType = draw || layer || tag === 'g' ? motion[tag] : tag;
      const variants = draw ? (stroke ? draw : undefined) : layer && layers[layer];
      return createElement(Tag, {
        key,
        ...attrs,
        ...(variants && { variants }),
        ...((stroke || (!draw && layer && !part.inherit)) && { initial: 'initial', animate: controls }),
      }, children?.map(renderPart));
    }

    return (
      <motion.svg
        xmlns="http://www.w3.org/2000/svg"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap={shape.rounded ? 'round' : undefined}
        strokeLinejoin={shape.rounded ? 'round' : undefined}
        variants={!draw && shape.layer ? layers[shape.layer] : undefined}
        initial={shape.controls ? 'initial' : undefined}
        animate={shape.controls ? controls : undefined}
        className={draw || shape.normalizePath ? cn(className, pathClassName) : className}
        {...props}
      >
        {shape.parts.map(renderPart)}
      </motion.svg>
    );
  }

  function Glyph(props: Props) {
    return <IconWrapper icon={Drawing} {...props} />;
  }
  Glyph.displayName = name;
  return Glyph;
}
