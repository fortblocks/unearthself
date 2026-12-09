declare module "fengari" {
  type LuaString = Uint8Array;

  export interface LuaState {
    readonly brand: unique symbol;
  }

  interface FengariLua {
    LUA_OK: number;
    LUA_TNIL: number;
    lua_close(state: LuaState): void;
    lua_gettop(state: LuaState): number;
    lua_newtable(state: LuaState): void;
    lua_pcall(state: LuaState, nargs: number, nresults: number, messageHandler: number): number;
    lua_pushjsfunction(state: LuaState, fn: (state: LuaState) => number): void;
    lua_pushliteral(state: LuaState, value: string): void;
    lua_pushnil(state: LuaState): void;
    lua_rawseti(state: LuaState, index: number, position: number): void;
    lua_setfield(state: LuaState, index: number, name: LuaString): void;
    lua_setglobal(state: LuaState, name: LuaString): void;
    lua_tointeger(state: LuaState, index: number): number;
    lua_tostring(state: LuaState, index: number): LuaString | null;
    lua_type(state: LuaState, index: number): number;
  }

  interface FengariAux {
    luaL_loadstring(state: LuaState, code: LuaString): number;
    luaL_newstate(): LuaState;
  }

  interface FengariLib {
    luaL_openlibs(state: LuaState): void;
  }

  const fengari: {
    lua: FengariLua;
    lauxlib: FengariAux;
    lualib: FengariLib;
    to_jsstring(value: LuaString | null): string;
    to_luastring(value: string): LuaString;
  };
  export default fengari;
}
