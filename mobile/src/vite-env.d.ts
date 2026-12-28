/// <reference types="vite/client" />

declare const __APP_VERSION__: string;
declare const __CAN_DO_VERSION__: string;
declare const __DEFAULT_ABRP_API_KEY__: string;

declare module 'virtual:can-do-vehicles' {
  import type { Vehicle } from '@frontend/types/catalog';
  export const catalogVersion: string;
  export const vehicles: Vehicle[];
}

declare module 'virtual:can-do-catalog' {
  import type { Catalog } from '@frontend/types/catalog';
  export const fullCatalog: Catalog;
}
