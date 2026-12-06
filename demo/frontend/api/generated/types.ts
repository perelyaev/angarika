// Сгенерировано из IR Angarika. Не редактируйте вручную — регенерируйте.
export interface GetUsersQuery {
  page?: number;
  sort?: "asc" | "desc";
}

export type GetUsersResponse = ({ id: number; name: string; role: "admin" | "member"; nickname?: string | null })[];

export interface PostUsersBody {
  name: string;
  role: "admin" | "member";
  nickname?: string | null;
}

export interface PostUsersResponse {
  id: number;
  name: string;
  role: "admin" | "member";
  nickname?: string | null;
}

export interface PostContactBody {
  name: string;
  email: string;
  message: string;
  website?: string;
}

export interface PostContactResponse {
  ok: boolean;
}

export interface WsChatInbound {
  text: string;
}

export interface WsChatOutbound {
  from: string;
  text: string;
}
