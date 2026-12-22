# 調査 4: ドラム音源の設計と、簡易ドラム/ドラムキットへの取り込み(2026-12-22〜23)

ユーザーの依頼「世間一般のドラムインストゥルメントの設計等を調査し、輸入できるようにしたいが可能か」「多くの楽器があるので総合的に」への調査。系統ごとの調査 6 本 + コードの確認 1 本 + 原典に当たり直す検証 2 本。**実物のキットは 1 つも開いていない**(ダウンロードには許可が要るため。SFZ 2 種の定義テキストだけは公開リポジトリで読んだ)。iPhone 実機の確認もない。規約の読みは法的助言ではない。

## 1. 結論

- **できる**: 公開形式(SFZ、SF2、DecentSampler、Hydrogen、Bitwig .multisample)、WAV のフォルダ、MPC 2 のキット。鳴らす側(強さの段 × テイク)はエンジンにもうある(`HitSet`)。足りないのは、1 鍵に録音を 1 つしか持てないデータの形と、読み取り役。
- **できない**: 有償音源の製品ライブラリそのもの(Superior Drummer / EZdrummer / Addictive Drums 2 / BFD3 / SSD5.5 の製品音 / Kontakt の保護されたライブラリ)。公開された仕様も読み取り役も見つからない。暗号化の有無は未確認なので、画面では「非公開の形式なので対応していません」と言う。
- **合成の設定は読める**: Microtonic、DrumSynth(.ds)、LMMS Kicker、Geonkick は中身が文字。いまのつまみに押し込まず、汎用の声を 1 つ足して受けるのがよい(5 章)。

## 2. 市販の生ドラム音源の設計

| 製品 | 公表・計測されている作り |
|---|---|
| Superior Drummer 3 | 約 230 GB。最大 25 段の強さ。近接 + オーバーヘッド + 部屋、さらにサラウンド用 11 本 |
| Addictive Drums 2 | 18 点、14 チャンネル。段ごとに交代の音。シンバルは近接マイクなし。スネアの共振(ジャー)を別に録音 |
| SSD 5.5 | 最大 24 段 × 12 テイク。同じ楽器の連打は前の余韻を引き継いで重ねすぎない |
| NI Studio Drummer | 最大 25 段 × 6。右手・左手の音が別 |
| BFD3 | スネアで最大 80 段。かぶり量・タムの共振を調節できる |
| Perfect Drums | 3 段 × 8 テイク(開発者の発言)。メモリを抑えるため段を絞る |
| MODO DRUM | **キック・スネア・タムは合成、ハイハット・シンバルは録音** |

共通する型: (1) 強さの段 × 交代のテイク、(2) マイク別の録音を混ぜる、(3) ハイハットの開閉の打ち切り、(4) スネアは中央・リムショット・サイドスティック、(5) かぶりは切れる別成分。

簡易ドラムに効く学び:
- MODO の分け方は「胴ものは合成、金物は録音」が製品として成り立つ証拠。簡易ドラムも金物だけ取り込みで補える。
- 減らすなら段よりテイク(NI の Lite 版、SSD の省メモリ設定がそうしている)。ただし Perfect Drums は逆。
- 連打の自然さは、音量だけでなく打点(倍音のつり合い)を少し動かすとよい。
- キックやタムでスネアの響き線が小さく鳴る成分は、合成で安く作れる。

出典: [SD3](https://www.toontrack.com/product/superior-drummer-3/)、[AD2 マニュアル](https://assets.xlnaudio.com/documents/addictive-drums-manual.pdf)、[SSD5.5 マニュアル](https://download.stevenslatedrums.com/ssd5/SSD5.5%20User%20Manual.pdf)、[Studio Drummer マニュアル](https://docs.native-instruments.com/pdf-guides/Studio_Drummer_Manual_English.pdf)、[SOS: BFD3](https://www.soundonsound.com/reviews/fxpansion-bfd3)、[KVR: Perfect Drums](https://www.kvraudio.com/forum/viewtopic.php?p=6701364)、[SOS: MODO DRUM](https://www.soundonsound.com/reviews/ik-multimedia-modo-drum)

## 3. 形式ごとの可否

| 形式 | 可否 | 要点 |
|---|---|---|
| WAV のフォルダ・zip | ○ | 名前から楽器・段・テイクを推す(`_vl3_rr2` など)。外れは手で直す |
| SFZ | ○ | テキスト + 録音。FL Studio の FPC も「Export kit as SFZ file」で書ける(中身は実物で要確認) |
| SF2 | ○ | 1 ファイル・無圧縮 16 bit。ドラムは慣例でバンク 128。iPhone で扱いやすい見込み |
| SF3 | △ | 中が Ogg。Safari の decodeAudioData は頭を落とす報告があり、自前の復号が要る |
| DecentSampler | ○/× | 保護なしは zip + XML。保護付きは開かない |
| Hydrogen | ○ | tar.gz + XML。段・テイク・打ち切り・GM ノートあり |
| Bitwig .multisample | ○ | 公開仕様の zip + XML。1 ファイル 1 楽器 |
| Akai MPC | ○/△ | MPC 2 の .xpm は XML。MPC 3 の JSON は実物が要る |
| Ableton .adg | △ | gzip XML。利用者自身の録音なら可。公式パックの多くは暗号化 |
| Logic .exs | △ | 解析済みのバイナリ。録音は別に選んでもらう。CAF は復号が課題 |
| Battery / Maschine | △ | 暗号化されていなければ ConvertWithMoss(PC のソフト)で SFZ にして取り込む。.mxgrp の読み取り役は見つからない |
| DrumGizmo | △ | 1 打の WAV に 13〜16 本のマイク。いまの `decode()` は先頭 2 本だけ残すので、部屋の音だけになりうる |
| Studio One .soundx | 未確認 | .multisample と同じ中身らしい。実物が要る |
| 製品ライブラリ(SD3、EZD3、AD2、BFD3、SSD5.5) | × | 非公開。1 章 |

出典: [SFZ](https://sfzformat.com/opcodes/)、[SF2 仕様](https://www.polyphone.io/doc/files/sf_specifications_v2.04.pdf)、[Safari の Ogg の件](https://bugs.webkit.org/show_bug.cgi?id=328809)、[DecentSampler](https://decentsampler-developers-guide.readthedocs.io/en/stable/the-groups-element.html)、[Hydrogen](https://raw.githubusercontent.com/hydrogen-music/hydrogen/main/data/xsd/drumkit.xsd)、[.multisample](https://github.com/bitwig/multisample)、[ConvertWithMoss の形式の資料](https://github.com/git-moss/ConvertWithMoss/blob/main/documentation/README-FORMATS.md)、[FPC](https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/plugins/FPC.htm)、[DrumGizmo](https://drumgizmo.org/wiki/doku.php?id=documentation:file_formats)

間違えやすい所:
- **強さが二重に効く**: 弱い録音はもう小さい。ノートの強さをそのまま掛けると小さくなりすぎる。形式ごとに曲線が違う(SFZ は 2 乗、DecentSampler は直線、SF2 は独自)。段の中心の強さで元の音量になるよう、焼くときに補正する。
- **段は混ぜずに切り替える**: `SampleSound` は隣の段を混ぜる。同じ音を 2 通りに整えたものなら良いが、別々の録音では打ち消し合う。
- 同じ強さに当たる複数の録音は、マイク・テイク・左右・重ねのどれか。テイクを足し合わせる、マイクを 1 本だけ取る、が典型の失敗。
- SFZ は `#include`(.txt も)と `#define`(パスの中も)を先に展開しないと録音が見つからないキットがある。
- MuldjordKit はスネアの下マイクの位相を反転する必要がある。

## 4. 規約(読んだ範囲。法的助言ではない)

- どこも「自分の曲に使う」は可、「1 打ずつの音を人に渡す」は不可。無料で渡すのも配布になる。
- **1 打ずつ WAV にして自分だけのキットにする**のは、製品で分かれる:
  - 道具の制限が見つからない: [Splice](https://splice.com/terms)、[Loopmasters](https://loopmasters.com/cloud/terms_of_service)(サーバーに置くのは禁止)
  - 名指しでは禁じていないが、可とも書いていない: [Toontrack](https://www.toontrack.com/end-user-license-agreement/)(6(g)。古い PDF 版はもっと厳しい)、[XLN](https://www.xlnaudio.com/terms_and_conditions)
  - 禁止に読める・不明: [Native Instruments 3.7](https://www.native-instruments.com/en/company/legal-information/end-user-license-agreement/)、[BFD3 のマニュアル](https://internal.bfddrums.com/manuals/BFD30/introduction.htm)、[Ableton](https://www.ableton.com/en/eula/)(自社の音は自社製品でだけ)
  - 規約を確認できていない: Steven Slate、GetGood Drums、Image-Line、Akai など。Samples From Mars は「ウェブサイト・アプリでの使用」を禁じる文言があり、売り手に確認が要る
- **一番危ないのはプロジェクトファイル**: `.easysampler` に取り込んだ音が入るので、渡すと配布になりうる。取り込んだキットに出どころと規約を残し、渡すときに音を抜けるようにする。
- アプリに同梱するなら CC0 だけ。

試しに使えるキット(利用条件はそれぞれのページで確認):

| キット | 条件 | 大きさ | 形式 |
|---|---|---|---|
| [Virtuosity Drums](https://github.com/sfzinstruments/virtuosity_drums) | CC0 | 約 1.2 GB(zip) | SFZ |
| [Frankensnare](https://github.com/sfzinstruments/karoryfer.frankensnare)(スネア集) | CC0 | 約 366 MB(zip) | SFZ |
| [GeneralUser GS](https://github.com/mrbumpy409/GeneralUser-GS) | 独自。音楽は自由。作者が一部の音の出どころを保証できないと断っている | 約 32 MB | SF2 |
| [AVL Drumkits](http://www.bandshed.net/avldrumkits/) | CC BY-SA 3.0。作者は曲へのクレジット不要と明記(動画は言及なし) | 14〜42 MB | SFZ / SF2 / Hydrogen |
| [SamsSonor](https://github.com/sfzinstruments/SamsSonor) | CC BY-SA 4.0。動画に使うのは避ける | 約 36 MB | SFZ |

## 5. 合成の設定の取り込み(「合成を前提に」の方針に合う側)

| 形式 | 中身 | 見込み |
|---|---|---|
| Sonic Charge Microtonic `.mtpreset` | テキスト。1 ファイルに 8 音 | 近い音。曲線は非公開で、公開されている移植も耳で合わせたもの |
| DrumSynth `.ds` | テキスト。計算のしかたが公開(LMMS、GPL-2.0) | 音程のある部分はほぼ同じ、ノイズは同じにならない |
| LMMS Kicker `.xpf` | XML | キック・タムはよく合う |
| Geonkick `.gkit` | JSON。鍵と打ち切りも持つ | 読むのは楽だが、専用の合成が要る |
| Kick 2/3、PunchBox、Drumazon 2 など | 非公開・未確認 | 音で書き出して取り込む(規約は要確認) |

いまのつまみ(`DrumTone`)は楽器ごとの標準の音からの相対値なので、押し込むと別の音になる。**絶対値(Hz・ms・dB)で持つ汎用の声**を 1 つ足す: 波形 + 音程の落ち方(形も)+ ノイズ(低域/帯域/高域の切り替え、独自の長さと立ち上がり)+ 混ぜ具合 + 歪み + EQ 1 点。これは輸入がなくても、簡易ドラムの幅を広げる。

輸入と関係なく簡易ドラムに足りない所: 歪みのつまみ、ノイズのフィルター、スネア以外のノイズの長さ、強さで音程の落ち・ノイズの量を変えること、キックの音程の落ち幅(いま最大 5.7 倍。808 風の .ds は 10 倍)、909 風スネアの 2 つ目の胴鳴り(約 1.47 倍)、シンバルの帯域ごとの消え方。

出典: [.mtpreset の実物](https://raw.githubusercontent.com/schollz/supertonic/main/data/default.mtpreset)、[DrumSynth.cpp](https://raw.githubusercontent.com/LMMS/lmms/master/src/core/DrumSynth.cpp)、[KickerOsc.h](https://raw.githubusercontent.com/LMMS/lmms/master/plugins/Kicker/KickerOsc.h)、[Geonkick](https://raw.githubusercontent.com/quamplex/geonkick/main/doc/Geonkick_User_Guide.md)

## 6. EasySampler 側で変える所

- **データ**: `KitSlot` に強さの段の表(下限の強さ、音量、テイクの区間)を足し、1 鍵の全テイクを 1 本の録音につなげて持つ。録音の id が 1 つのままなので、保存・プロジェクトファイル・コピー・ライブラリの仕組みを変えずに済む。
- **鳴らし方**: `HitSet` に「混ぜずに切り替える」印。`usualHit` は 0.8 ちょうどの段がないと一番弱い段を返すので直す。
- **打ち切り**: 42/44/46 の固定をデータにする。
- **メモリ**: 録音は 3 か所(元、焼いた音、音の処理側)に残る。16 鍵 × 4 段 × 4 テイク × 2 秒ステレオの計算値は約 547 MiB で、Safari の目安 [約 1.5 GB](https://bugs.webkit.org/show_bug.cgi?id=277848) に対して重い。12 鍵 × 3 段 × 2 テイク × 平均 1.2 秒なら約 92 MiB。取り込むときに段・テイク・長さを選んで減らし、見込みの MB を出す。
- **固まり**: いまの焼き方は画面と同じ所で動く。256 打で約 10 秒(この PC で計測した 1 打の時間からの計算)なので、小分けか別の所で焼く。
- **読み取り**: zip と tar.gz はブラウザの機能で開ける(iOS 16.4 以降)。フォルダ選択は iOS 18.4 以降なので、zip も受ける。
- **自動ミックス**: 取り込んだキットのつり合いを、楽器ごとの音量合わせで崩さない。
- **取り込みは取り消せるように**: キットは曲の「元に戻す」に入っていない。前のキットを残してから入れ替える。

## 7. 作る順の案(1 は 2026-12-23 に実装: design.md 101。2 以降は未着手)

1. 土台(6 章のデータ・切り替え・補正・打ち切り・メモリ)+ **WAV フォルダ/zip、SFZ、SF2**。確認の画面(元の楽器 → 鍵、段とテイク、MB、規約)。
2. **合成の汎用の声** + Microtonic、続けて .ds と Kicker。
3. DecentSampler、Hydrogen、.multisample、MPC 2。
4. 実物が手に入れば: MPC 3、Ableton、.exs、.soundx。
- 非公開の音源向け: 1 打ずつの WAV、または全打を並べた長い WAV 1 本を無音で切って鍵・段・テイクに割り当てる入口。規約の注意を出す。

## 8. 未確認

- iPhone での FLAC の頭のそろい方、大きなキットの上限、ファイル選択が .sfz / .sf2 / .h2drumkit を受けるか。
- FPC の SFZ が交代・打ち切りを残すか。MPC 3 のドラム、.adg の打ち切りの項目名、.soundx の中身。
- SSD・GGD・Image-Line・Akai・D16・Sonic Academy の規約、いまの BFD の規約。日本の私的複製の扱い。
