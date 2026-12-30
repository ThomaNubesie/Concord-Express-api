-- Permis et lois / Licensing screen for ConcordXpress drivers (2026-12-30).
-- Copied VERBATIM from LoadQ's live public.loadq_licensing_docs (project kzjptcpjpwlxfofzhyku) on 2026-12-30.
-- Official texts only: never edit body text from memory. Same markup as LoadQ (## heading, [[h]]/[[c]] blocks, ==hl==, ++cd++).
-- active=false hides a tab. The City of Ottawa email (to the operator, about the 140 George St lot) is held hidden until
-- Thomas confirms it should be shown to ConcordXpress drivers.
create table if not exists public.cx_licensing_docs (
  key text primary key, sort int not null default 0, active boolean not null default true,
  tab_fr text not null, tab_en text not null, heading_fr text, heading_en text, note_fr text, note_en text,
  from_name text, from_title text, sent_at timestamptz, subject text,
  body text, body_fr text, body_en text, fr_is_translation boolean, en_is_translation boolean,
  legend_hl_fr text, legend_hl_en text, legend_cd_fr text, legend_cd_en text,
  tag_hl_fr text, tag_hl_en text, tag_cd_fr text, tag_cd_en text,
  url text, url_fr text, url_en text, url_label_fr text, url_label_en text,
  updated_at timestamptz not null default now()
);
alter table public.cx_licensing_docs enable row level security;
revoke all on public.cx_licensing_docs from anon, authenticated;

insert into public.cx_licensing_docs (active,key,sort,tab_fr,tab_en,heading_fr,heading_en,note_fr,note_en,from_name,from_title,sent_at,subject,body,body_fr,body_en,fr_is_translation,en_is_translation,legend_hl_fr,legend_hl_en,legend_cd_fr,legend_cd_en,tag_hl_fr,tag_hl_en,tag_cd_fr,tag_cd_en,url,url_fr,url_en,url_label_fr,url_label_en) values (false,$cx$city_ottawa_2026_12_21$cx$,1,$cx$Ville$cx$,$cx$City$cx$,null,null,$cx$L’article 6 renvoie aux véhicules de covoiturage de l’article 2 (1), disposition 2 : voir l’onglet Ontario.$cx$,$cx$Section 6 refers to the carpool vehicles in section 2 (1), paragraph 2: see the Ontario tab.$cx$,$cx$Tania McCumber, Ville d'Ottawa$cx$,$cx$Program Manager, Enforcement / Gestionnaire de programme, Application$cx$,$cx$2026-12-21T17:06:24+00:00$cx$,$cx$RE: Unlicensed vehicle-for-hire activity at 140 George Street: our compliance, our evidence, and a request to work with you$cx$,$cx$Derick,

A legal review has been completed of the service you provide, and it has been determined you are a carpooling service as you are completely rides to and from Ottawa to other jurisdictions and municipalities. This type of service is regulated by the province of Ontario and not subject to our Vehicle for Hire Bylaw as indicated in Section 6 of the Provincial Regulation.

Regards,

Tania McCumber$cx$,$cx$Derick,

Un examen juridique du service que vous offrez a été effectué, et ==il a été déterminé que vous êtes un service de covoiturage==, puisque vos trajets se font uniquement à destination et en provenance d’Ottawa, vers d’autres territoires et municipalités. Ce type de service est réglementé par la province de l’Ontario et ==n’est pas assujetti à notre règlement sur les véhicules de location (Vehicle for Hire Bylaw), comme l’indique l’article 6 du règlement provincial.==

Salutations,

Tania McCumber$cx$,$cx$Derick,

A legal review has been completed of the service you provide, and ==it has been determined you are a carpooling service== as you are completely rides to and from Ottawa to other jurisdictions and municipalities. This type of service is regulated by the province of Ontario and ==not subject to our Vehicle for Hire Bylaw as indicated in Section 6 of the Provincial Regulation.==

Regards,

Tania McCumber$cx$,true,false,$cx$Passage clé$cx$,$cx$Key passage$cx$,$cx$Conditions à respecter$cx$,$cx$Conditions to meet$cx$,null,null,null,null,$cx$https://www.ontario.ca/laws/regulation/r21418$cx$,$cx$https://www.ontario.ca/fr/lois/reglement/r21418$cx$,null,$cx$Règlement cité (fichier Word, français) · ontario.ca$cx$,$cx$Cited regulation (Word file) · ontario.ca$cx$) on conflict (key) do nothing;

insert into public.cx_licensing_docs (active,key,sort,tab_fr,tab_en,heading_fr,heading_en,note_fr,note_en,from_name,from_title,sent_at,subject,body,body_fr,body_en,fr_is_translation,en_is_translation,legend_hl_fr,legend_hl_en,legend_cd_fr,legend_cd_en,tag_hl_fr,tag_hl_en,tag_cd_fr,tag_cd_en,url,url_fr,url_en,url_label_fr,url_label_en) values (true,$cx$ontario_reg_s6$cx$,2,$cx$Ontario$cx$,$cx$Ontario$cx$,$cx$Règlement de l'Ontario 418/21, article 6$cx$,$cx$Ontario Regulation 418/21, section 6$cx$,$cx$Texte officiel français du Règlement de l'Ontario 418/21 (Véhicules de transport de passagers), version prise le 3 juin 2021, tel que publié sur ontario.ca. Cité par la Ville le 21 décembre 2026.$cx$,$cx$Official text of Ontario Regulation 418/21 (Passenger Transportation Vehicles), as made on June 3, 2021, as published on ontario.ca. Cited by the City on December 21, 2026.$cx$,null,null,null,null,$cx$Article 6 / Section 6 — Non-application of by-laws, s. 195.1 of the Act

6.  (1)  A business licensing by-law of a municipality that applies to owners, operators or drivers of vehicles providing passenger transportation for compensation does not apply in respect of a vehicle that is part of a class designated under subsection (2) that,
(a) travels between two points, at least one of which is outside the municipality; and
(b) does not take on and discharge the same passenger within the municipality.
(2)  The following are designated as classes of passenger transportation vehicles for the purposes of subsection (1):
[…]
2. Carpool vehicles described in paragraph 2 of subsection 2 (1).
(3)  For the purposes of clause (1) (a) and clause 195.1 (1) (a) of the Act, travelling between two points includes travelling between two points and making one or more stops along the route.

———

Article 2 (1), disposition 2 / Section 2 (1), paragraph 2 (cited in 6 (2) 2)

2.  (1)  This Regulation, except section 13, does not apply to a passenger transportation vehicle that belongs to one or more of the following classes of vehicles:
1. Ambulances or patient transfer services vehicles.
2. Carpool vehicles, if the carpool vehicle is transporting one or more passengers who are part of a carpool and the following criteria are met:
i. No fee is charged or paid to the driver, owner or lessee of the carpool vehicle for the passengers’ transportation, except an amount to reimburse the expenses of operating the motor vehicle on a non-profit basis.
ii. The driver of the carpool vehicle does not take passengers on more than one one-way or round trip in a day.

———

Article 1 (1) — définitions / definitions

“carpool” means an arrangement to transport persons on a one-way or round trip where the taking of passengers is incidental to the driver’s purpose for the trip and includes arrangements to transport persons on a round trip between the residences, or places reasonably convenient to the residences, of any or all of the driver and passengers and a common destination, including the driver’s and passengers’ place of employment or education, or a place reasonably convenient to the driver’s and passengers’ various places of employment or education; (“covoiturage”)
“carpool vehicle” means, subject to subsection (2), a motor vehicle that has seating for one to nine passengers and that is used in a carpool; (“véhicule de covoiturage”)$cx$,$cx$## Article 6 — Non-application des règlements municipaux et de l’article 195.1 du Code
[[h]]
6. (1) Le règlement sur les permis d’entreprise d’une municipalité qui s’applique aux propriétaires, aux utilisateurs ou aux conducteurs de véhicules fournissant un service de transport de passagers moyennant rémunération ne s’applique pas à l’égard d’un véhicule appartenant à une catégorie désignée en vertu du paragraphe (2) qui réunit les conditions suivantes :
a) il se déplace entre deux points, dont au moins un se situe à l’extérieur de la municipalité;
b) il ne fait ni monter ni descendre les mêmes passagers dans la municipalité.
[[/h]]
(2) Les véhicules suivants sont désignés comme catégories de véhicules de transport de passagers pour l’application du paragraphe (1) :
[…]
[[h]]
2. Les véhicules de covoiturage visés à la disposition 2 du paragraphe 2 (1).
[[/h]]
(3) Pour l’application de l’alinéa (1) a) et de l’alinéa 195.1 (1) a) du Code, un déplacement entre deux points comprend le fait de se déplacer entre deux points et de faire un ou plusieurs arrêts pendant le trajet.

## Article 2 (1), disposition 2 (cité au 6 (2) 2)
2. (1) Le présent règlement, à l’exception de l’article 13, ne s’applique pas à un véhicule de transport de passagers qui appartient à une ou plusieurs des catégories suivantes de véhicules :
1. Ambulances ou véhicules fournissant un service de transfert de patients.
2. Véhicules de covoiturage, si le véhicule transporte un ou plusieurs passagers faisant partie d’un covoiturage et que les critères suivants sont remplis :
[[c]]
i. Aucuns frais ne doivent être exigés du conducteur, du propriétaire ou du locataire du véhicule de covoiturage ou payés à ceux-ci pour le transport des passagers, sauf le montant requis pour rembourser les frais engagés dans l’utilisation du véhicule automobile dans un but non lucratif.
ii. Le conducteur du véhicule de covoiturage ne fait pas plus d’un déplacement simple ou aller-retour par jour avec des passagers.
[[/c]]

## Article 1 (1) — définitions
«covoiturage» Entente visant à transporter des personnes pour un déplacement simple ou aller-retour ++si la prise de passagers est accessoire à la raison pour laquelle le conducteur fait le déplacement++. Sont comprises les ententes visant à transporter des personnes pour un déplacement aller-retour entre la résidence du conducteur et celle d’un ou de tous les passagers, ou un lieu à proximité raisonnable de ces résidences, et une destination commune, notamment le lieu de travail ou l’établissement d’enseignement du conducteur et des passagers ou un lieu à proximité raisonnable des divers lieux de travail ou établissements d’enseignement des passagers. («carpool»)
«véhicule de covoiturage» Sous réserve du paragraphe (2), véhicule automobile qui compte entre une et neuf places assises pour les passagers et qui est utilisé dans le cadre d’un covoiturage. («carpool vehicle»)$cx$,$cx$## Section 6 — Non-application of by-laws, s. 195.1 of the Act
[[h]]
6. (1) A business licensing by-law of a municipality that applies to owners, operators or drivers of vehicles providing passenger transportation for compensation does not apply in respect of a vehicle that is part of a class designated under subsection (2) that,
(a) travels between two points, at least one of which is outside the municipality; and
(b) does not take on and discharge the same passenger within the municipality.
[[/h]]
(2) The following are designated as classes of passenger transportation vehicles for the purposes of subsection (1):
[…]
[[h]]
2. Carpool vehicles described in paragraph 2 of subsection 2 (1).
[[/h]]
(3) For the purposes of clause (1) (a) and clause 195.1 (1) (a) of the Act, travelling between two points includes travelling between two points and making one or more stops along the route.

## Section 2 (1), paragraph 2 (cited in 6 (2) 2)
2. (1) This Regulation, except section 13, does not apply to a passenger transportation vehicle that belongs to one or more of the following classes of vehicles:
1. Ambulances or patient transfer services vehicles.
2. Carpool vehicles, if the carpool vehicle is transporting one or more passengers who are part of a carpool and the following criteria are met:
[[c]]
i. No fee is charged or paid to the driver, owner or lessee of the carpool vehicle for the passengers’ transportation, except an amount to reimburse the expenses of operating the motor vehicle on a non-profit basis.
ii. The driver of the carpool vehicle does not take passengers on more than one one-way or round trip in a day.
[[/c]]

## Section 1 (1) — definitions
“carpool” means an arrangement to transport persons on a one-way or round trip ++where the taking of passengers is incidental to the driver’s purpose for the trip++ and includes arrangements to transport persons on a round trip between the residences, or places reasonably convenient to the residences, of any or all of the driver and passengers and a common destination, including the driver’s and passengers’ place of employment or education, or a place reasonably convenient to the driver’s and passengers’ various places of employment or education; (“covoiturage”)
“carpool vehicle” means, subject to subsection (2), a motor vehicle that has seating for one to nine passengers and that is used in a carpool; (“véhicule de covoiturage”)$cx$,false,false,$cx$Passage cité par la Ville$cx$,$cx$Passage cited by the City$cx$,$cx$Conditions à respecter$cx$,$cx$Conditions to meet$cx$,$cx$CITÉ PAR LA VILLE$cx$,$cx$CITED BY THE CITY$cx$,$cx$CONDITIONS$cx$,$cx$CONDITIONS$cx$,$cx$https://www.ontario.ca/laws/regulation/r21418$cx$,$cx$https://www.ontario.ca/fr/lois/reglement/r21418$cx$,null,$cx$Télécharger le texte officiel français (Word) · ontario.ca$cx$,$cx$Download the official text (Word) · ontario.ca$cx$) on conflict (key) do nothing;

insert into public.cx_licensing_docs (active,key,sort,tab_fr,tab_en,heading_fr,heading_en,note_fr,note_en,from_name,from_title,sent_at,subject,body,body_fr,body_en,fr_is_translation,en_is_translation,legend_hl_fr,legend_hl_en,legend_cd_fr,legend_cd_en,tag_hl_fr,tag_hl_en,tag_cd_fr,tag_cd_en,url,url_fr,url_en,url_label_fr,url_label_en) values (true,$cx$quebec_trpa$cx$,3,$cx$Québec$cx$,$cx$Québec$cx$,$cx$Loi concernant le transport rémunéré de personnes par automobile (RLRQ, c. T-11.2), articles 150, 151 et 168$cx$,$cx$Act respecting remunerated passenger transportation by automobile (CQLR, c. T-11.2), sections 150, 151 and 168$cx$,$cx$Texte officiel, à jour au 15 octobre 2026 (Éditeur officiel du Québec). Le montant visé à l’article 168, 5° est fixé par un règlement du gouvernement, non reproduit ici.$cx$,$cx$Official English text, updated to October 15, 2026 (Québec Official Publisher). The amount referred to in section 168, paragraph 5 is set by a government regulation, not reproduced here.$cx$,null,null,null,null,$cx$150. Le répondant d’un système de transport peut inscrire une personne et une automobile sans que les conditions prévues aux articles 47 et 49 soient remplies, lorsque cette personne agit comme chauffeur de cette automobile aux seules fins d’offrir du covoiturage et que cette automobile n’est pas utilisée à d’autres fins dans le cadre de ce système.

151. Pour l’application de l’article 150, le covoiturage s’entend du transport rémunéré de personnes par automobile qui remplit les conditions suivantes :
1° l’automobile utilisée est un véhicule de promenade au sens de l’article 4 du Code de la sécurité routière (chapitre C-24.2);
2° le chauffeur décide de la destination finale et la prise de passagers à bord est accessoire à la raison pour laquelle il se déplace;
3° le chauffeur effectue au plus deux courses par jour n’excédant pas, ensemble, 13 heures, à moins que le point de départ et la destination finale de toutes les courses qu’il effectue dans une même journée ne soient situés sur le territoire d’une même communauté métropolitaine, en ce cas, il effectue au plus quatre courses par jour n’excédant pas, cumulativement, 100 km;
4° l’automobile est utilisée pour offrir du transport rémunéré de personnes seulement pour effectuer les courses visées au paragraphe 3°.

Une course visée au paragraphe 3° du premier alinéa débute à l’embarquement du premier passager et se termine au débarquement du dernier passager. Une telle course ne se termine même si tous les passagers débarquent à un même arrêt pourvu qu’un nouveau passager y embarque.

168. À l’exception de l’article 167, les dispositions de la présente loi ne s’appliquent pas au transport de personnes par automobile dans les cas suivants :
1° le transport d’élèves organisé en vertu de la Loi sur l’instruction publique (chapitre I-13.3), de la Loi sur l’instruction publique pour les autochtones cris, inuit et naskapis (chapitre I-14) ou de la Loi sur l’enseignement privé (chapitre E-9.1);
2° le transport de courtoisie offert par un conducteur rémunéré par une entreprise, mais offert gratuitement aux clients de celle-ci;
3° le transport de personnes offert à l’occasion de baptêmes, de mariages ou de funérailles ou le transport de personnes par automobile antique de plus de 30 ans;
4° le transport par ambulance;
5° le covoiturage qui remplit les conditions prévues aux paragraphes 1° et 2° de l’article 151 et tout autre transport de personnes lorsque la somme versée pour le transport offert au moyen d’une même automobile n’excède pas le montant prévu par règlement du gouvernement.$cx$,$cx$## Article 168
168. À l’exception de l’article 167, les dispositions de la présente loi ne s’appliquent pas au transport de personnes par automobile dans les cas suivants :
1° le transport d’élèves organisé en vertu de la Loi sur l’instruction publique (chapitre I-13.3), de la Loi sur l’instruction publique pour les autochtones cris, inuit et naskapis (chapitre I-14) ou de la Loi sur l’enseignement privé (chapitre E-9.1);
2° le transport de courtoisie offert par un conducteur rémunéré par une entreprise, mais offert gratuitement aux clients de celle-ci;
3° le transport de personnes offert à l’occasion de baptêmes, de mariages ou de funérailles ou le transport de personnes par automobile antique de plus de 30 ans;
4° le transport par ambulance;
[[h]]
5° le covoiturage qui remplit les conditions prévues aux paragraphes 1° et 2° de l’article 151 et tout autre transport de personnes lorsque la somme versée pour le transport offert au moyen d’une même automobile n’excède pas le montant prévu par règlement du gouvernement.
[[/h]]

## Article 151
151. Pour l’application de l’article 150, le covoiturage s’entend du transport rémunéré de personnes par automobile qui remplit les conditions suivantes :
[[c]]
1° l’automobile utilisée est un véhicule de promenade au sens de l’article 4 du Code de la sécurité routière (chapitre C-24.2);
2° le chauffeur décide de la destination finale et la prise de passagers à bord est accessoire à la raison pour laquelle il se déplace;
[[/c]]
3° le chauffeur effectue au plus deux courses par jour n’excédant pas, ensemble, 13 heures, à moins que le point de départ et la destination finale de toutes les courses qu’il effectue dans une même journée ne soient situés sur le territoire d’une même communauté métropolitaine, en ce cas, il effectue au plus quatre courses par jour n’excédant pas, cumulativement, 100 km;
4° l’automobile est utilisée pour offrir du transport rémunéré de personnes seulement pour effectuer les courses visées au paragraphe 3°.
Une course visée au paragraphe 3° du premier alinéa débute à l’embarquement du premier passager et se termine au débarquement du dernier passager. Une telle course ne se termine même si tous les passagers débarquent à un même arrêt pourvu qu’un nouveau passager y embarque.

## Article 150
150. Le répondant d’un système de transport peut inscrire une personne et une automobile sans que les conditions prévues aux articles 47 et 49 soient remplies, lorsque cette personne agit comme chauffeur de cette automobile aux seules fins d’offrir du covoiturage et que cette automobile n’est pas utilisée à d’autres fins dans le cadre de ce système.$cx$,$cx$## Section 168
168. The provisions of this Act, except section 167, do not apply to passenger transportation by automobile in the following cases:
(1) student transportation provided or organized under the Education Act (chapter I-13.3), the Education Act for Cree, Inuit and Naskapi Native Persons (chapter I-14) or the Act respecting private education (chapter E-9.1);
(2) courtesy transportation offered by a driver remunerated by an enterprise, but offered free of charge to its customers;
(3) passenger transportation offered for baptisms, weddings or funerals or passenger transportation using antique automobiles over 30 years old;
(4) transportation by ambulance; or
[[h]]
(5) carpooling that meets the conditions set out in paragraphs 1 and 2 of section 151 and any other passenger transportation where the sum paid for transportation offered using the same automobile does not exceed the amount prescribed by government regulation.
[[/h]]

## Section 151
151. For the purposes of section 150, carpooling means remunerated passenger transportation by automobile that meets the following conditions:
[[c]]
(1) the automobile used is a passenger vehicle within the meaning of section 4 of the Highway Safety Code (chapter C-24.2);
(2) the driver decides on the final destination, and taking passengers on board is incidental to the driver’s reason for going there;
[[/c]]
(3) the driver makes no more than two trips per day not exceeding a total of 13 hours, unless the starting point and final destination of all trips the driver makes in the same day are located in the territory of the same metropolitan community, in which case the driver makes no more than four trips per day not exceeding, cumulatively, 100 km; and
(4) the automobile is used for remunerated passenger transportation only to make trips referred to in paragraph 3.
A trip referred to in subparagraph 3 of the first paragraph begins when the first passenger boards the vehicle and ends when the last passenger leaves the vehicle. Such a trip does not end even if all the passengers leave the vehicle at the same stop provided a new passenger boards the vehicle at that stop.

## Section 150
150. A transportation system operator may register a person and an automobile without the conditions set out in sections 47 and 49 being met if that person acts as the driver of the automobile for the sole purpose of offering carpooling and the automobile is not used for any other purposes as part of that system.$cx$,false,false,$cx$Exclusion du covoiturage$cx$,$cx$Carpooling exclusion$cx$,$cx$Conditions à respecter$cx$,$cx$Conditions to meet$cx$,$cx$EXCLUSION$cx$,$cx$EXCLUSION$cx$,$cx$CONDITIONS 1° ET 2° (RENVOI DE 168, 5°)$cx$,$cx$CONDITIONS 1 AND 2 (REFERRED TO IN 168, PARA. 5)$cx$,$cx$https://www.legisquebec.gouv.qc.ca/fr/document/lc/T-11.2$cx$,null,null,$cx$Ouvrir sur LégisQuébec$cx$,$cx$Open on LégisQuébec$cx$) on conflict (key) do nothing;
