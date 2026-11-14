// The railway lines of the model, stations in line order (only those inside the map), with readings.
//
// `track`    regex on the OSM `name` of the line's railway ways (the path is routed station to station on them)
// `edges`    'start' / 'end': the line continues off the map before the first / after the last station
// `official` timetable from the Kyoto City Transportation Bureau CSVs (subway)
// `services` (other lines) a pattern timetable: per train type, the stations it stops at and its headways by
//            time band [fromHour, toHour, minutes]. These lines publish no open timetable data, so their
//            trains follow the operators' standard patterns, with run times computed from track length.

export const TYPES = {
  local: { ja: '普通', kana: 'ふつう', en: 'Local', color: '#5b6b7a' },
  semiexp: { ja: '準急', kana: 'じゅんきゅう', en: 'Semi-Express', color: '#2d7d46' },
  express: { ja: '急行', kana: 'きゅうこう', en: 'Express', color: '#c0392b' },
  ltdexp: { ja: '特急', kana: 'とっきゅう', en: 'Limited Express', color: '#c0392b' },
  rapid: { ja: '快速', kana: 'かいそく', en: 'Rapid', color: '#e67e22' },
  srapid: { ja: '新快速', kana: 'しんかいそく', en: 'Special Rapid', color: '#2471a3' },
  miyakoji: { ja: 'みやこ路快速', kana: 'みやこじかいそく', en: 'Miyakoji Rapid', color: '#e67e22' },
  nozomi: { ja: 'のぞみ', kana: 'のぞみ', en: 'Nozomi', color: '#d4a017' },
  hikari: { ja: 'ひかり', kana: 'ひかり', en: 'Hikari', color: '#c0392b' },
  kodama: { ja: 'こだま', kana: 'こだま', en: 'Kodama', color: '#2471a3' },
  haruka: { ja: '特急はるか', kana: 'とっきゅうはるか', en: 'Ltd. Exp. Haruka', color: '#c0392b' },
  torokko: { ja: 'トロッコ列車', kana: 'とろっこれっしゃ', en: 'Romantic Train', color: '#9a6b1f' },
};

// station readings (also used for off-map destinations)
export const NAMES = {
  国際会館: ['こくさいかいかん', 'Kokusaikaikan'], 松ヶ崎: ['まつがさき', 'Matsugasaki'], 北山: ['きたやま', 'Kitayama'],
  北大路: ['きたおおじ', 'Kitaōji'], 鞍馬口: ['くらまぐち', 'Kuramaguchi'], 今出川: ['いまでがわ', 'Imadegawa'],
  丸太町: ['まるたまち', 'Marutamachi'], 烏丸御池: ['からすまおいけ', 'Karasuma Oike'], 四条: ['しじょう', 'Shijō'],
  五条: ['ごじょう', 'Gojō'], 京都: ['きょうと', 'Kyōto'], 九条: ['くじょう', 'Kujō'], 十条: ['じゅうじょう', 'Jūjō'],
  くいな橋: ['くいなばし', 'Kuinabashi'], 竹田: ['たけだ', 'Takeda'],
  御陵: ['みささぎ', 'Misasagi'], 蹴上: ['けあげ', 'Keage'], 東山: ['ひがしやま', 'Higashiyama'],
  三条京阪: ['さんじょうけいはん', 'Sanjō Keihan'], 京都市役所前: ['きょうとしやくしょまえ', 'Kyōto Shiyakusho-mae'],
  二条城前: ['にじょうじょうまえ', 'Nijōjō-mae'], 二条: ['にじょう', 'Nijō'], 西大路御池: ['にしおおじおいけ', 'Nishiōji Oike'],
  太秦天神川: ['うずまさてんじんがわ', 'Uzumasa Tenjingawa'],
  出町柳: ['でまちやなぎ', 'Demachiyanagi'], 神宮丸太町: ['じんぐうまるたまち', 'Jingū-Marutamachi'], 三条: ['さんじょう', 'Sanjō'],
  祇園四条: ['ぎおんしじょう', 'Gion-Shijō'], 清水五条: ['きよみずごじょう', 'Kiyomizu-Gojō'], 七条: ['しちじょう', 'Shichijō'],
  東福寺: ['とうふくじ', 'Tōfukuji'], 鳥羽街道: ['とばかいどう', 'Toba-kaidō'], 伏見稲荷: ['ふしみいなり', 'Fushimi-Inari'],
  龍谷大前深草: ['りゅうこくだいまえふかくさ', 'Ryūkokudai-mae-Fukakusa'], 藤森: ['ふじのもり', 'Fujinomori'],
  京都河原町: ['きょうとかわらまち', 'Kyōto-Kawaramachi'], 烏丸: ['からすま', 'Karasuma'], 大宮: ['おおみや', 'Ōmiya'],
  西院: ['さいいん', 'Saiin'], 西京極: ['にしきょうごく', 'Nishikyōgoku'], 桂: ['かつら', 'Katsura'], 洛西口: ['らくさいぐち', 'Rakusaiguchi'],
  上桂: ['かみかつら', 'Kami-Katsura'], 松尾大社: ['まつおたいしゃ', 'Matsuo-taisha'], 嵐山: ['あらしやま', 'Arashiyama'],
  西大路: ['にしおおじ', 'Nishiōji'], 桂川: ['かつらがわ', 'Katsuragawa'], 梅小路京都西: ['うめこうじきょうとにし', 'Umekōji-Kyōtonishi'],
  丹波口: ['たんばぐち', 'Tambaguchi'], 円町: ['えんまち', 'Emmachi'], 花園: ['はなぞの', 'Hanazono'], 太秦: ['うずまさ', 'Uzumasa'],
  嵯峨嵐山: ['さがあらしやま', 'Saga-Arashiyama'], 稲荷: ['いなり', 'Inari'], 東寺: ['とうじ', 'Tōji'], 上鳥羽口: ['かみとばぐち', 'Kamitobaguchi'],
  四条大宮: ['しじょうおおみや', 'Shijō-Ōmiya'], 西大路三条: ['にしおおじさんじょう', 'Nishiōji-Sanjō'], 山ノ内: ['やまのうち', 'Yamanouchi'],
  嵐電天神川: ['らんでんてんじんがわ', 'Randen-Tenjingawa'], 蚕ノ社: ['かいこのやしろ', 'Kaiko-no-yashiro'],
  太秦広隆寺: ['うずまさこうりゅうじ', 'Uzumasa-Kōryūji'], 帷子ノ辻: ['かたびらのつじ', 'Katabiranotsuji'], 有栖川: ['ありすがわ', 'Arisugawa'],
  車折神社: ['くるまざきじんじゃ', 'Kurumazaki-jinja'], 鹿王院: ['ろくおういん', 'Rokuōin'], 嵐電嵯峨: ['らんでんさが', 'Randen-Saga'],
  北野白梅町: ['きたのはくばいちょう', 'Kitano-Hakubaichō'],
  '等持院・立命館大学衣笠キャンパス前': ['とうじいん・りつめいかんだいがくきぬがさきゃんぱすまえ', 'Tōjiin / Ritsumeikan Univ. Kinugasa Campus'],
  龍安寺: ['りょうあんじ', 'Ryōanji'], 妙心寺: ['みょうしんじ', 'Myōshinji'], 御室仁和寺: ['おむろにんなじ', 'Omuro-Ninnaji'],
  宇多野: ['うたの', 'Utano'], 鳴滝: ['なるたき', 'Narutaki'], 常盤: ['ときわ', 'Tokiwa'], 撮影所前: ['さつえいじょまえ', 'Satsueisho-mae'],
  元田中: ['もとたなか', 'Mototanaka'], '茶山・京都芸術大学': ['ちゃやま・きょうとげいじゅつだいがく', 'Chayama / Kyoto Univ. of the Arts'],
  一乗寺: ['いちじょうじ', 'Ichijōji'], 修学院: ['しゅうがくいん', 'Shūgakuin'], 宝ヶ池: ['たからがいけ', 'Takaragaike'],
  三宅八幡: ['みやけはちまん', 'Miyake-Hachiman'], トロッコ嵯峨: ['とろっこさが', 'Torokko Saga'], トロッコ嵐山: ['とろっこあらしやま', 'Torokko Arashiyama'],
  // destinations off the map
  新田辺: ['しんたなべ', 'Shin-Tanabe'], 近鉄奈良: ['きんてつなら', 'Kintetsu-Nara'], 六地蔵: ['ろくじぞう', 'Rokujizō'],
  びわ湖浜大津: ['びわこはまおおつ', 'Biwako-Hamaōtsu'], 四宮: ['しのみや', 'Shinomiya'], 淀屋橋: ['よどやばし', 'Yodoyabashi'],
  中書島: ['ちゅうしょじま', 'Chūshojima'], 樟葉: ['くずは', 'Kuzuha'], 大阪梅田: ['おおさかうめだ', 'Ōsaka-Umeda'], 高槻市: ['たかつきし', 'Takatsuki-shi'],
  姫路: ['ひめじ', 'Himeji'], 米原: ['まいばら', 'Maibara'], 野洲: ['やす', 'Yasu'], 草津: ['くさつ', 'Kusatsu'], 西明石: ['にしあかし', 'Nishi-Akashi'],
  大阪: ['おおさか', 'Ōsaka'], 関西空港: ['かんさいくうこう', 'Kansai Airport'], 亀岡: ['かめおか', 'Kameoka'], 園部: ['そのべ', 'Sonobe'],
  城崎温泉: ['きのさきおんせん', 'Kinosaki-onsen'], 天橋立: ['あまのはしだて', 'Amanohashidate'], 奈良: ['なら', 'Nara'], 城陽: ['じょうよう', 'Jōyō'],
  橿原神宮前: ['かしはらじんぐうまえ', 'Kashiharajingū-mae'], 大和西大寺: ['やまとさいだいじ', 'Yamato-Saidaiji'],
  東京: ['とうきょう', 'Tōkyō'], 新大阪: ['しんおおさか', 'Shin-Ōsaka'], 博多: ['はかた', 'Hakata'],
  八瀬比叡山口: ['やせひえいざんぐち', 'Yase-Hieizanguchi'], 鞍馬: ['くらま', 'Kurama'], トロッコ亀岡: ['とろっこかめおか', 'Torokko Kameoka'],
};

const ALL = (line) => line.stations.map((_, i) => i);

export const LINES = [
  {
    id: 'karasuma', ja: '烏丸線', kana: 'からすません', en: 'Karasuma Line', op: '京都市営地下鉄', opEn: 'Kyoto Municipal Subway',
    color: '#1f9a50', kind: 'subway', cars: 6, carLen: 20, track: /^京都市営地下鉄烏丸線$/, official: '02',
    stations: ['国際会館', '松ヶ崎', '北山', '北大路', '鞍馬口', '今出川', '丸太町', '烏丸御池', '四条', '五条', '京都', '九条', '十条', 'くいな橋', '竹田'],
  },
  {
    id: 'tozai', ja: '東西線', kana: 'とうざいせん', en: 'Tōzai Line', op: '京都市営地下鉄', opEn: 'Kyoto Municipal Subway',
    color: '#e1592a', kind: 'subway', cars: 6, carLen: 16.5, track: /^京都市営地下鉄東西線$/, official: '01', edges: ['start'],
    // timetable stations east of the map (and the Keihan Keishin line) are reached through the eastern edge
    stations: ['御陵', '蹴上', '東山', '三条京阪', '京都市役所前', '烏丸御池', '二条城前', '二条', '西大路御池', '太秦天神川'],
  },
  {
    id: 'keihan', ref: { from: '出町柳', to: '七条', type: 'ltdexp', minutes: 7, source: '特急 出町柳 21:11 → 七条 21:18 (ekitan route planner, 2026)' }, ja: '京阪本線', kana: 'けいはんほんせん', en: 'Keihan Main Line', op: '京阪電気鉄道', opEn: 'Keihan Railway',
    color: '#24539f', kind: 'rail', cars: 7, carLen: 18.7, track: /^京阪電気鉄道(京阪本線|鴨東線)$/, edges: ['end'], vmax: 75,
    stations: ['出町柳', '神宮丸太町', '三条', '祇園四条', '清水五条', '七条', '東福寺', '鳥羽街道', '伏見稲荷', '龍谷大前深草', '藤森'],
    services: [
      { type: 'ltdexp', stops: ['出町柳', '神宮丸太町', '三条', '祇園四条', '七条'], dest: ['淀屋橋', '出町柳'], cars: 8,
        wk: [[5.8, 24, 10]], hol: [[5.8, 24, 10]] },
      { type: 'semiexp', stops: 'all', dest: ['淀屋橋', '出町柳'], wk: [[6, 9.5, 10], [16.5, 20, 10]], hol: [] },
      { type: 'local', stops: 'all', dest: ['中書島', '出町柳'], wk: [[5.2, 7, 12], [7, 23.8, 10]], hol: [[5.2, 23.8, 10]] },
    ],
  },
  {
    id: 'hankyu', ref: { from: '京都河原町', to: '桂', type: 'local', minutes: 11, source: 'typical 普通 journey; 京都河原町 → 長岡天神 普通 19 min for 13.6 km (ekitan)' }, ja: '阪急京都線', kana: 'はんきゅうきょうとせん', en: 'Hankyu Kyoto Line', op: '阪急電鉄', opEn: 'Hankyu Railway',
    color: '#6e1f2b', kind: 'rail', cars: 8, carLen: 19, track: /^阪急電鉄京都線$/, edges: ['end'], vmax: 80,
    stations: ['京都河原町', '烏丸', '大宮', '西院', '西京極', '桂', '洛西口'],
    services: [
      { type: 'ltdexp', stops: ['京都河原町', '烏丸', '大宮', '桂'], dest: ['大阪梅田', '京都河原町'], wk: [[6, 23.5, 10]], hol: [[6, 23.5, 10]] },
      { type: 'semiexp', stops: 'all', dest: ['大阪梅田', '京都河原町'], wk: [[6, 23.3, 10]], hol: [[6, 23.3, 10]] },
      { type: 'local', stops: 'all', dest: ['高槻市', '京都河原町'], wk: [[5.1, 24, 10]], hol: [[5.1, 24, 10]] },
    ],
  },
  {
    id: 'hankyu-arashiyama', refLike: 'hankyu', ja: '阪急嵐山線', kana: 'はんきゅうあらしやません', en: 'Hankyu Arashiyama Line', op: '阪急電鉄', opEn: 'Hankyu Railway',
    color: '#6e1f2b', kind: 'rail', cars: 6, carLen: 19, track: /^阪急電鉄嵐山線$/, vmax: 70,
    stations: ['桂', '上桂', '松尾大社', '嵐山'],
    services: [{ type: 'local', stops: 'all', dest: ['嵐山', '桂'], wk: [[5.6, 23.6, 15]], hol: [[5.6, 23.6, 15]] }],
  },
  {
    id: 'jr-kyoto', ref: { from: '京都', to: '桂川', type: 'local', minutes: 6.5, source: 'typical 普通 journey (route planners)' }, ja: 'JR京都線', kana: 'じぇいあーるきょうとせん', en: 'JR Kyoto Line (Tōkaidō)', op: 'JR西日本', opEn: 'JR West',
    color: '#1b6fb5', kind: 'rail', cars: 7, carLen: 20, track: /^(JR)?東海道本線$/, edges: ['start', 'end'], vmax: 110,
    stations: ['京都', '西大路', '桂川'],
    services: [
      { type: 'srapid', stops: ['京都'], dest: ['姫路', '米原'], cars: 12, wk: [[5.8, 23.6, 15]], hol: [[5.8, 23.6, 15]] },
      { type: 'rapid', stops: ['京都'], dest: ['大阪', '野洲'], cars: 8, wk: [[6, 9, 15], [16, 23, 15]], hol: [] },
      { type: 'local', stops: 'all', dest: ['西明石', '草津'], wk: [[5, 24, 7.5]], hol: [[5, 24, 7.5]] },
      { type: 'haruka', stops: ['京都'], dest: ['関西空港', '京都'], cars: 6, wk: [[6.5, 21.5, 30]], hol: [[6.5, 21.5, 30]], origin: '京都' },
    ],
  },
  {
    id: 'jr-sagano', ref: { from: '京都', to: '嵯峨嵐山', type: 'local', minutes: 16, source: 'typical 普通 journey; 快速 ~11 min (Kyoto City tourism site)' }, ja: 'JR嵯峨野線', kana: 'じぇいあーるさがのせん', en: 'JR Sagano Line (San-in)', op: 'JR西日本', opEn: 'JR West',
    color: '#9b2d6e', kind: 'rail', cars: 6, carLen: 20, track: /^(JR山陰線|山陰本線)$/, edges: ['end'], vmax: 90,
    stations: ['京都', '梅小路京都西', '丹波口', '二条', '円町', '花園', '太秦', '嵯峨嵐山'],
    services: [
      { type: 'local', stops: 'all', dest: ['園部', '京都'], wk: [[5, 24, 15]], hol: [[5, 24, 15]] },
      { type: 'ltdexp', stops: ['京都', '二条'], dest: ['城崎温泉', '京都'], cars: 4, wk: [[7.5, 21, 60]], hol: [[7.5, 21, 60]] },
    ],
  },
  {
    id: 'jr-nara', ref: { from: '京都', to: '稲荷', type: 'local', minutes: 5, source: 'typical 普通 journey (route planners)' }, ja: 'JR奈良線', kana: 'じぇいあーるならせん', en: 'JR Nara Line', op: 'JR西日本', opEn: 'JR West',
    color: '#a0662f', kind: 'rail', cars: 4, carLen: 20, track: /^JR奈良線$/, edges: ['end'], vmax: 90,
    stations: ['京都', '東福寺', '稲荷'],
    services: [
      { type: 'local', stops: 'all', dest: ['城陽', '京都'], wk: [[5.3, 24, 15]], hol: [[5.3, 24, 15]] },
      { type: 'miyakoji', stops: ['京都', '東福寺'], dest: ['奈良', '京都'], cars: 6, wk: [[9, 17, 30]], hol: [[9, 17, 30]] },
    ],
  },
  {
    id: 'kintetsu', ref: { from: '京都', to: '竹田', type: 'local', minutes: 8, source: 'route planners show 7–10 min' }, ja: '近鉄京都線', kana: 'きんてつきょうとせん', en: 'Kintetsu Kyoto Line', op: '近畿日本鉄道', opEn: 'Kintetsu Railway',
    color: '#d1322e', kind: 'rail', cars: 6, carLen: 20, track: /^近畿日本鉄道京都線$/, edges: ['end'], vmax: 90,
    stations: ['京都', '東寺', '十条', '上鳥羽口', '竹田'],
    services: [
      { type: 'ltdexp', stops: ['京都'], dest: ['近鉄奈良', '京都'], cars: 4, wk: [[6.5, 22.5, 15]], hol: [[6.5, 22.5, 15]] },
      { type: 'express', stops: ['京都', '東寺', '竹田'], dest: ['近鉄奈良', '京都'], wk: [[6, 23, 15]], hol: [[6, 23, 15]] },
      { type: 'local', stops: 'all', dest: ['新田辺', '京都'], wk: [[5.2, 24, 15]], hol: [[5.2, 24, 15]] },
    ],
  },
  {
    id: 'shinkansen', ja: '東海道新幹線', kana: 'とうかいどうしんかんせん', en: 'Tōkaidō Shinkansen', op: 'JR東海', opEn: 'JR Central',
    color: '#e8890c', kind: 'shinkansen', cars: 16, carLen: 25, track: /^東海道新幹線$/, edges: ['start', 'end'], vmax: 170, accel: 0.6,
    stations: ['京都'],
    services: [
      { type: 'nozomi', stops: 'all', dest: ['博多', '東京'], wk: [[6.2, 22.8, 6]], hol: [[6.2, 22.8, 6]] },
      { type: 'hikari', stops: 'all', dest: ['新大阪', '東京'], wk: [[6.5, 22, 30]], hol: [[6.5, 22, 30]] },
      { type: 'kodama', stops: 'all', dest: ['新大阪', '東京'], wk: [[6.4, 22.5, 30]], hol: [[6.4, 22.5, 30]] },
    ],
  },
  {
    id: 'randen', ref: { from: '四条大宮', to: '嵐山', type: 'local', minutes: 24, source: '四条大宮 → 嵐山 24 min (Kyoto City tourism site)' }, ja: '嵐電 嵐山本線', kana: 'らんでん あらしやまほんせん', en: 'Randen Arashiyama Line', op: '京福電気鉄道', opEn: 'Keifuku Electric Railroad',
    color: '#6b3f8f', kind: 'tram', cars: 1, carLen: 14, track: /^京福電気鉄道嵐山本線$/, vmax: 40,
    stations: ['四条大宮', '西院', '西大路三条', '山ノ内', '嵐電天神川', '蚕ノ社', '太秦広隆寺', '帷子ノ辻', '有栖川', '車折神社', '鹿王院', '嵐電嵯峨', '嵐山'],
    services: [{ type: 'local', stops: 'all', dest: ['嵐山', '四条大宮'], wk: [[5.6, 23.6, 10]], hol: [[5.6, 23.6, 10]] }],
  },
  {
    id: 'randen-kitano', refLike: 'randen', ja: '嵐電 北野線', kana: 'らんでん きたのせん', en: 'Randen Kitano Line', op: '京福電気鉄道', opEn: 'Keifuku Electric Railroad',
    color: '#6b3f8f', kind: 'tram', cars: 1, carLen: 14, track: /^京福電気鉄道北野線$/, vmax: 40,
    stations: ['北野白梅町', '等持院・立命館大学衣笠キャンパス前', '龍安寺', '妙心寺', '御室仁和寺', '宇多野', '鳴滝', '常盤', '撮影所前', '帷子ノ辻'],
    services: [{ type: 'local', stops: 'all', dest: ['帷子ノ辻', '北野白梅町'], wk: [[5.8, 23.5, 10]], hol: [[5.8, 23.5, 10]] }],
  },
  {
    id: 'eizan', ref: { from: '出町柳', to: '宝ヶ池', type: 'local', minutes: 9, source: '出町柳 22:44 → 宝ヶ池 22:53 (ekitan route planner, 2026)' }, ja: '叡山電車', kana: 'えいざんでんしゃ', en: 'Eizan Electric Railway', op: '叡山電鉄', opEn: 'Eizan Electric Railway',
    color: '#4f9a3a', kind: 'tram', cars: 1, carLen: 16, track: /^叡山電鉄叡山本線$/, edges: ['end'], vmax: 50,
    stations: ['出町柳', '元田中', '茶山・京都芸術大学', '一乗寺', '修学院', '宝ヶ池', '三宅八幡'],
    services: [{ type: 'local', stops: 'all', dest: ['八瀬比叡山口', '出町柳'], wk: [[5.6, 23.5, 15]], hol: [[5.6, 23.5, 15]] }],
  },
  {
    id: 'torokko', ja: '嵯峨野トロッコ列車', kana: 'さがのとろっこれっしゃ', en: 'Sagano Romantic Train', op: '嵯峨野観光鉄道', opEn: 'Sagano Scenic Railway',
    color: '#9a6b1f', kind: 'rail', cars: 5, carLen: 14, track: /^嵯峨野観光鉄道$|^JR山陰線$/, edges: ['end'], vmax: 25,
    stations: ['トロッコ嵯峨', 'トロッコ嵐山'],
    services: [{ type: 'torokko', stops: 'all', dest: ['トロッコ亀岡', 'トロッコ嵯峨'], wk: [[9.03, 16.1, 60]], hol: [[9.03, 16.1, 60]], seasonal: true }],
  },
];

export { ALL };
