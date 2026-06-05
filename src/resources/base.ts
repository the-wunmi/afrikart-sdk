import type { HttpClient } from "../http.ts";

export abstract class Resource {
  constructor(protected readonly http: HttpClient) {}
}
