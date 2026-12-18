'use client';
/** Keep typing in the native multiline input while a scoped Zero popover offers people. */
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import { Popover, PopoverAnchor, PopoverContent, PopoverViewport } from '../popover';
import { Button } from '../ui/button';
import { MessagingAvatar } from './messaging-avatar';
import { useChatPopover } from './use-chat-popover';
import { editedMentions, insertMention, mentionQuery } from './workspace-mentions';
import type { MessagingComposerProps } from './messaging-composer';
import './composer-mentions.css';

const fold = (name: string) => name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

/** Keep every option keyboard reachable, but never download a whole group's photos on one keystroke. */
function useMentionPhotos(root: HTMLDivElement | null, roster: string) {
  const [visible, setVisible] = useState<ReadonlySet<number>>(new Set());
  useLayoutEffect(() => {
    if (!root || root.children.length <= 8 || typeof IntersectionObserver === 'undefined') return;
    const positions = new Map(Array.from(root.children, (node, index) => [node, index] as const));
    const rows = new Set<number>();
    let current = true;
    const observer = new IntersectionObserver(entries => {
      if (!current) return;
      for (const entry of entries) {
        const index = positions.get(entry.target);
        if (index === undefined) continue;
        if (entry.isIntersecting) rows.add(index); else rows.delete(index);
      }
      setVisible(new Set(rows));
    }, { root, rootMargin: '44px 0px' });
    for (const child of positions.keys()) observer.observe(child);
    return () => { current = false; observer.disconnect(); };
  }, [root, roster]);
  return visible;
}

/** Anchor to the textarea without changing its role or stealing focus from a phone keyboard. */
export function useComposerMentions({ value, onChange, onTyping, mentions = [], mentionTargets, disabled, sending,
  maxLength = 20000 }: MessagingComposerProps) {
  const input = useRef<HTMLTextAreaElement>(null);
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
  const restore = useRef<{ text: string; caret: number } | null>(null);
  const escaped = useRef<{ text: string; caret: number } | null>(null);
  const [cursor, setCursor] = useState<number | null>(null), [highlight, setHighlight] = useState('');
  const listId = useId(), placement = useChatPopover();
  const range = !disabled && !sending && mentionTargets && cursor !== null ? mentionQuery(value, cursor, mentions) : null;
  const search = range && fold(range.query);
  const matches = range && mentionTargets ? mentionTargets.filter(person => person.kind === 'user'
    && (!search || fold(person.label).includes(search))
    && value.length - range.caret + range.start + person.label.length + 1 <= maxLength) : [];
  const index = Math.max(0, matches.findIndex(person => person.id === highlight));
  const open = matches.length > 0;
  const optionId = (position: number) => listId + '-' + position;
  const photos = useMentionPhotos(viewport, JSON.stringify(matches.map(person => person.id)));

  useLayoutEffect(() => {
    const pending = restore.current;
    if (!pending) return;
    restore.current = null;
    if (input.current?.value === pending.text) input.current.setSelectionRange(pending.caret, pending.caret);
  });
  useLayoutEffect(() => {
    const row = viewport?.children[index];
    if (!open || !row || !viewport) return;
    // Scroll only the short list. Scrolling any ancestor can move the keyboard or the transcript.
    const item = row.getBoundingClientRect(), frame = viewport.getBoundingClientRect();
    if (item.top < frame.top) viewport.scrollTop -= frame.top - item.top;
    else if (item.bottom > frame.bottom) viewport.scrollTop += item.bottom - frame.bottom;
  }, [open, index, value, viewport]);

  function dismiss() { setCursor(null); setHighlight(''); }
  function escape() {
    // Radix handles Escape in document capture. A subsequent textarea select/keyup
    // can report the same caret again before the dismissal finishes.
    const field = input.current;
    if (field) escaped.current = { text: field.value, caret: field.selectionStart };
    dismiss();
  }
  function select(field: HTMLTextAreaElement) {
    if (escaped.current?.text === field.value && escaped.current.caret === field.selectionStart
      && field.selectionStart === field.selectionEnd) return;
    escaped.current = null;
    if (mentionTargets && field.selectionStart === field.selectionEnd && field === field.ownerDocument.activeElement) {
      if (field.selectionStart !== cursor) { setCursor(field.selectionStart); setHighlight(''); }
    } else dismiss();
  }
  function edit(field: HTMLTextAreaElement, composing: boolean) {
    const text = field.value;
    if (mentionTargets) {
      escaped.current = null;
      if (!composing) select(field);
      setHighlight('');
      onChange(text, editedMentions(value, text, field.selectionStart, mentions));
    } else onChange(text);
    onTyping?.(text);
  }
  function choose(position: number) {
    const field = input.current, target = matches[position];
    if (!field || !range || !target || field.value !== value || field.selectionStart !== range.caret
      || field.selectionEnd !== range.caret || field.disabled || field.getAttribute('aria-readonly') === 'true') return;
    const next = insertMention(value, range, target, mentions, maxLength);
    if (!next) return;
    restore.current = next;
    field.focus({ preventScroll: true });
    dismiss();
    onChange(next.text, next.mentions);
    onTyping?.(next.text);
  }
  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (!open) return false;
    if (event.key === 'Escape') escape();
    else if (event.key === 'Enter') choose(index);
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const offset = event.key === 'ArrowDown' ? 1 : -1;
      setHighlight(matches[(index + matches.length + offset) % matches.length]!.id);
    } else return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }
  const fieldProps = mentionTargets ? {
    ref: input, 'data-slot': 'textarea', 'aria-autocomplete': 'list' as const, 'aria-haspopup': 'listbox' as const,
    'aria-controls': open ? listId : undefined, 'aria-activedescendant': open ? optionId(index) : undefined,
  } : {};
  function wrap(field: ReactElement) {
    if (!mentionTargets) return field;
    return <Popover open={open} onOpenChange={next => { if (!next) dismiss(); }}>
      <PopoverAnchor asChild>{field}</PopoverAnchor>
      <PopoverContent {...placement} side="top" align="start" role="presentation" className="zero-messaging-mentions"
        onOpenAutoFocus={event => event.preventDefault()} onCloseAutoFocus={event => event.preventDefault()}
        onEscapeKeyDown={event => { event.preventDefault(); if (!event.isComposing && event.keyCode !== 229) escape(); }}
        onInteractOutside={event => { if (event.target === input.current) event.preventDefault(); }}>
        <PopoverViewport ref={setViewport} role="listbox" id={listId} aria-label="Mention someone">
          {matches.map((person, i) => <Button key={person.id} role="option" id={optionId(i)} type="button"
            tabIndex={-1} aria-selected={index === i} variant="ghost" animateIcon={false}
            onPointerMove={event => { if (event.pointerType === 'mouse') setHighlight(person.id); }}
            onPointerDown={event => { if (event.isPrimary && event.button === 0) event.preventDefault(); }}
            onMouseDown={event => event.preventDefault()} onClick={() => choose(i)}>
            <MessagingAvatar participant={matches.length <= 8 || photos.has(i) ? person : { ...person, avatar: undefined }} />
            <span dir="auto">{person.label}</span>
          </Button>)}
        </PopoverViewport>
      </PopoverContent>
    </Popover>;
  }
  return { wrap, fieldProps, dismiss, keyDown, edit, select };
}
