import type { Appearance } from './appearance';
import type { City } from './characters';

export interface Credentials {
  username: string;
  password: string;
}
export interface ServerEntry {
  index: number;
  name: string;
}
export interface CharacterRoster {
  characters: string[];
  cities: City[];
}
export type SessionPhase = 'offline' | 'login' | 'servers' | 'relay' | 'characters' | 'entering' | 'ready' | 'failed';
export interface CharacterRequest {
  slot: number;
  create?: {
    name: string;
    city: string;
    skills: {
      id: number;
      value: number;
    }[];
    appearance?: Appearance;
  };
}
