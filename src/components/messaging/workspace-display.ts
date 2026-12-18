/** Optional shell presentation. Authorization and command ownership remain in the workspace controller. */
import type { ReactNode } from 'react';
export interface InboxPosition {
  top: number;
  key?: string;
  id?: string;
  offset?: number;
}
export interface WorkspaceDisplay {
  compact: boolean;
  foreground: boolean;
  inboxActions?: ReactNode;
  conversationActions?: ReactNode;
  query: string;
  setQuery: (value: string) => void;
  position: InboxPosition;
  back: () => void;
}
