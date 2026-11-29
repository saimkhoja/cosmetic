// The signed-in user for the benchmark page: a Shop Admin (till) or the Admin, from ?role=
const role = new URLSearchParams(location.search).get('role') ?? 'shopadmin';
const profile = { id: 'u1', name: 'Bench', username: 'bench', role, shop_id: 'shop1', active: true };
export const useAuth = () => ({ status: 'ready', profile, offline: true, locked: false, signIn: async () => {}, signOut: async () => {}, unlock: async () => {}, reload: async () => {} });
export function AuthProvider({ children }: { children: unknown }) { return children; }
