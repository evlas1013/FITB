export {};

declare global {
  interface CastApiState {
    ready: boolean;
    available: boolean;
  }

  interface CastSession {
    getSessionId?: () => string;
    addMessageListener: (
      namespace: string,
      listener: (namespace: string, message: string | Record<string, unknown>) => void
    ) => void;
    sendMessage: (namespace: string, message: Record<string, unknown>) => Promise<void>;
  }

  interface CastStateChangedEvent {
    castState: string;
  }

  interface CastSessionStateChangedEvent {
    sessionState: string;
  }

  interface CastContextInstance {
    setOptions: (options: {
      receiverApplicationId: string;
      autoJoinPolicy: unknown;
      androidReceiverCompatible: boolean;
    }) => void;
    getCastState: () => string;
    getCurrentSession: () => CastSession | null;
    addEventListener: (
      eventType: string,
      handler: (event: CastStateChangedEvent & CastSessionStateChangedEvent) => void
    ) => void;
  }

  interface CastReceiverOptionsInstance {
    disableIdleTimeout: boolean;
    statusText: string;
    customNamespaces: Record<string, unknown>;
  }

  interface CastReceiverContextInstance {
    addEventListener: (
      eventType: string,
      handler: (event: { senderId?: string }) => void
    ) => void;
    addCustomMessageListener: (
      namespace: string,
      handler: (event: { senderId?: string; data: unknown }) => void
    ) => void;
    sendCustomMessage: (
      namespace: string,
      senderId: string | undefined,
      message: Record<string, unknown>
    ) => void;
    setApplicationState: (statusText: string) => void;
    start: (options: CastReceiverOptionsInstance) => void;
  }

  interface Window {
    __castApiState?: CastApiState;
    __onGCastApiAvailable?: (isAvailable: boolean) => void;
    chrome?: {
      cast?: {
        AutoJoinPolicy: {
          ORIGIN_SCOPED: unknown;
        };
      };
    };
    cast?: {
      framework?: {
        CastContext?: {
          getInstance: () => CastContextInstance;
        };
        CastState?: {
          NO_DEVICES_AVAILABLE: string;
        };
        CastContextEventType?: {
          CAST_STATE_CHANGED: string;
          SESSION_STATE_CHANGED: string;
        };
        SessionState?: {
          SESSION_STARTED: string;
          SESSION_RESUMED: string;
          SESSION_ENDED: string;
        };
        CastReceiverContext?: {
          getInstance: () => CastReceiverContextInstance;
        };
        CastReceiverOptions?: new () => CastReceiverOptionsInstance;
        system?: {
          EventType: {
            READY: string;
            SENDER_CONNECTED: string;
            SENDER_DISCONNECTED: string;
          };
          MessageType: {
            JSON: unknown;
          };
        };
      };
    };
  }
}
