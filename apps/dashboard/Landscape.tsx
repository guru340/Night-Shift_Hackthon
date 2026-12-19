// Shared night/sunrise illustration. All coordinates use the same 720 × 216 horizon.
export function Landscape({ sunrise = false }: Readonly<{ sunrise?: boolean }>) {
  return <svg aria-hidden="true" viewBox="0 0 720 216" preserveAspectRatio="xMaxYMid slice" className="landscape">
    <defs>
      <linearGradient id="sky" x2="0" y2="1">
        <stop stopColor={sunrise ? '#24233b' : '#10172d'} />
        <stop offset=".52" stopColor={sunrise ? '#b66558' : '#293d70'} />
        <stop offset=".76" stopColor={sunrise ? '#ffbd65' : '#6a75a5'} />
        <stop offset="1" stopColor="#1b2c4d" />
      </linearGradient>
      <linearGradient id="lake" x2="0" y2="1"><stop stopColor="#394f80"/><stop offset="1" stopColor="#141d32"/></linearGradient>
      <radialGradient id="glow"><stop stopColor="#ffe491" stopOpacity=".32"/><stop offset="1" stopColor="#ffd661" stopOpacity="0"/></radialGradient>
      <path id="pine" d="M0 0-5 13-2 12-8 23-4 22-11 35-6 33-13 47-2 44-2 52H2V44L13 47 6 33 11 35 4 22 8 23 2 12 5 13Z"/>
      <path id="spark" d="M0-4 1-1 4 0 1 1 0 4-1 1-4 0-1-1Z" />
    </defs>
    <path fill="url(#sky)" d="M0 0h720v216H0z" />
    <g fill="#fff2c8" opacity={sunrise ? '.3' : '.9'}>
      {[[237,25],[291,58],[409,16],[582,37],[670,60],[631,19],[361,90]].map(([x,y]) => <use key={x} href="#spark" x={x} y={y}/>)}
      {[24,31,7,13,65,51,33,49,85,51,10,77,19,64,31,40,95,46,29,82,51,55,9,83,19,29,77,32,21,73,17,48,9,53,37,71,8,47,75,26].map((y,i) =>
        <circle key={`${i}-${y}`} cx={149 + i * 14.4} cy={y} r={i % 4 ? '.8' : '1.3'} />)}
    </g>
    <path d="m392 66 46-20-38 19z" fill="#d6dffd" opacity=".54"/>
    <circle cx="529" cy={sunrise ? 122 : 57} r="101" fill="url(#glow)" />
    {sunrise ? <circle cx="529" cy="122" r="41" fill="#ffec96" /> :
      <path d="M532 28a30 30 0 1 0 24 43 29 29 0 0 1-24-43Z" fill="#ffdb66"/>}
    <path fill="#465785" d="m90 129 86-27 21 4 68-38 53 41 48-9 49 18 61-21 29 24 16-3 15 5 51-31 58 23 75-18v86H90z"/>
    <path fill="#273a63" d="m88 150 161-61 23 19 63-40 24 23 21 3 30 23 28 8 32 19 40-11 54-9 80-47 76 47v61H88Z"/>
    <path fill="#93a2cd" opacity=".75" d="m293 95 42-27 24 23 21 3 16 13-31-10-11 2-17-18 1 11-11-9zm286 21 65-39 26 16-23-8-13 14-2-5z"/>
    <path fill="#182a4b" d="m135 121 106-6 70 21 35-13 77 22 43 12 108-19 146-17v59H135Z"/>
    <path fill="url(#lake)" d="M240 154h480v62H240Z"/>
    <path fill="none" stroke="#8197c7" opacity=".55" d="M359 165h80m-40 5h67m-143 8h78m44-20h69m-95 22h66m-101 10h26m49-16h20m-53 23h46"/>
    <g fill="#132039">
      {[15,22,32,20,29,34,23,18,25,12,18,10,12,7,16,12].map((height,i) =>
        <use key={`${i}-${height}`} href="#pine" transform={`translate(${295+i*8} ${154-height}) scale(${height/52})`}/>)}
    </g>
    <path fill="#101b31" d="m458 156 91-23 123-9 48 10v33l-134-6Z"/>
    <g fill="#101a2f">
      <use href="#pine" transform="translate(529 104) scale(.9)"/><use href="#pine" transform="translate(511 120) scale(.65)"/>
      <use href="#pine" transform="translate(639 88) scale(1.2)"/><use href="#pine" transform="translate(657 76) scale(1.4)"/>
    </g>
    <g transform="translate(542 99)">
      <path fill="#0b1325" d="M0 45V22L19 4h41l14 17v24Z"/>
      <path fill="#20263a" d="M0 45V22L19 4l18 18v23Z"/>
      <path stroke="#8d95b4" strokeWidth="2" d="M-5 24 19 1h41l18 20M19 1l22 23" fill="none"/>
      <path fill="#10182a" d="M49 9V-5h7V9Z" />
      <path fill="#ffce68" d="M8 27h8v9H8zm12 0h9v9h-9zm25-1h6v8h-6zm12 0h6v8h-6z"/>
      <circle fill="url(#glow)" cx="17" cy="32" r="29"/>
    </g>
    <path stroke="#f6ca75" opacity=".58" d="M542 165h39m-34 4h27m-32 5h40m-25 5h15m-24 8h27"/>
    <path fill="#0b1120" d="m0 111 182 20 95 36 105 22 52 27H0zm720 17-80 38-32 16-61 13-54 21h227Z" />
    <g fill="#0b1120">
      <use href="#pine" transform="translate(268 62) scale(2.4)"/><use href="#pine" transform="translate(301 104) scale(1.6)"/>
      <use href="#pine" transform="translate(328 132) scale(1.2)"/><use href="#pine" transform="translate(365 146)"/>
      <use href="#pine" transform="translate(689 26) scale(3)"/><use href="#pine" transform="translate(649 105) scale(1.9)"/>
      <use href="#pine" transform="translate(620 137) scale(1.2)"/><use href="#pine" transform="translate(717 72) scale(2.4)"/>
    </g>
  </svg>;
}
