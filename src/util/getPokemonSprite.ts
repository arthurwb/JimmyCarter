export async function getPokemonSprite(id: number): Promise<string> {
    const response = await fetch(`https://pokeapi.co/api/v2/pokemon/${id}`);
    if (!response.ok) {
        throw new Error(`PokeAPI sprite error: ${response.status}`);
    }

    const pokemon: { sprites: { front_default: string | null } } = await response.json();
    if (!pokemon.sprites.front_default) {
        throw new Error(`No default sprite found for Pokémon ${id}`);
    }

    return pokemon.sprites.front_default;
}
