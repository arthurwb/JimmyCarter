import pokemon from '../../pokemon/pokemon.json'

export function getRandomPokemon() {
    const keys = Object.keys(pokemon);
    const randomKey = keys[Math.floor(Math.random() * keys.length)];

    const randomPokemon = pokemon[randomKey as keyof typeof pokemon];

    const pokemonName = randomPokemon.slug.eng;

    console.log(pokemonName);
    return pokemonName;
}