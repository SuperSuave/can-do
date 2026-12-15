/// <reference types="vite/client" />

declare module 'virtual:can-do-vehicles' {
  import type { Vehicle } from '@frontend/types/catalog';
  export const catalogVersion: string;
  export const vehicles: Vehicle[];
}
