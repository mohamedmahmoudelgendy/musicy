import { loadLocalCatalog } from './local-catalog.js';
import { el } from './ui-elements.js';

export async function discover(player, state, buildTrackRow) {
  const catalog = await loadLocalCatalog();
  const host = document.querySelector('#alphaMixes');
  const english = await fetch('./global-seed.json').then(r => r.json());
  const arabic = id => catalog.directory(id)?.tracks || [];
  const mix = lists => Array.from({length: 6}, (_, i) => lists.map(list => list[i])).flat().filter(Boolean);
  const artists = [...new Set([...state.likedTracks,...state.recentTracks].map(t=>t.artistId).filter(Boolean))];
  const personal = artists.map(id => catalog.directory(catalog.artist(id)?.id)?.tracks || []).filter(a=>a.length);
  const choices = [
    ['Egypt on repeat', mix(['123',...Object.keys(catalogSeeds).filter(i=>i!=='123')].slice(0,5).map(arabic))],
    ['Global rotation', mix(english.map(d=>d.tracks))],
    ['Arabic × Global', mix([arabic('123'), ...english.slice(0,2).map(d=>d.tracks), arabic(Object.keys(catalogSeeds).find(i=>i!=='123'))])],
  ];
  if(personal.length) choices.unshift(['Made for you',mix(personal)]);
  const cards=el('div','alpha-mixes');
  const list=el('div','alpha-mix-list');
  for(const [name,tracks] of choices) {
    if(!tracks.length) continue;
    const button=el('button','alpha-mix');
    const image=el('img'); image.src=tracks.find(t=>t.artworkUrl)?.artworkUrl || './sonora-hero.webp'; image.alt='';
    button.append(image,el('strong','',name),el('small','',tracks.length+' tracks'));
    button.onclick=()=>{
      const play=el('button','btn btn-primary','▶ Play mix'); play.onclick=()=>player.playTrackList(tracks,true);
      list.replaceChildren(el('h2','',name),play,...tracks.map(t=>buildTrackRow(t)));
      list.scrollIntoView({block:'nearest'});
    };
    cards.append(button);
  }
  host.replaceChildren(el('h2','','Your mixes'),cards,list);
}
const catalogSeeds=(await fetch('./catalog-index.json').then(r=>r.json())).directories;

