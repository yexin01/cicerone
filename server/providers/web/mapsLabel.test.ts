import { describe, expect, it } from 'vitest';
import { postcodeIn, splitLabel, townIn } from './mapsLabel.ts';

describe('splitLabel', () => {
  it.each<[label: string, name: string, address?: string]>([
    ['Pantheon', 'Pantheon'],
    [
      'Eiffel Tower, Av. Gustave Eiffel, 75007 Paris, France',
      'Eiffel Tower',
      'Av. Gustave Eiffel, 75007 Paris, France',
    ],
    ['Tim Ho Wan، Marina Bay Sands، Singapore', 'Tim Ho Wan', 'Marina Bay Sands, Singapore'],
    // only a comma with a space after it parts a label
    ['1,000 Steps Beach', '1,000 Steps Beach'],
    // an address by itself keeps its house number
    ['Colom, 14, 43001 Tarragona', 'Colom, 14', '43001 Tarragona'],
    ['R. Garrett, 122 - Chiado, Lisboa', 'R. Garrett, 122 - Chiado', 'Lisboa'],
    ['Sushi Dai, 6-chome-5-1 Toyosu, Tokyo 135-0061', 'Sushi Dai', '6-chome-5-1 Toyosu, Tokyo 135-0061'],
    ['Sushi Dai, 6-5-1 Toyosu, Tokyo', 'Sushi Dai', '6-5-1 Toyosu, Tokyo'],
    // a plus code stands in for the street; the "+" of a link reads as a space
    ['VGR4 5MC Falafel Sahyoun, Beirut, Lebanon', 'Falafel Sahyoun', 'Beirut, Lebanon'],
    ['3288+XJQ Old Fort, Bhurri', 'Old Fort', 'Bhurri'],
    ['W4QR F74, Ouenza', 'W4QR+F74', 'Ouenza'],
    ['2222 22 Club, Austin', '2222 22 Club', 'Austin'],
    [
      'The Dubai Mall - Financial Center Rd - Downtown Dubai - Dubai',
      'The Dubai Mall',
      'Financial Center Rd - Downtown Dubai - Dubai',
    ],
    ['Museu do Amanhã - Praça Mauá', 'Museu do Amanhã - Praça Mauá'],
    // Japan writes the name last
    [
      '〒111-0034 Tokyo, Taito, Kaminarimon, 2 Chome−1−14, 創吉',
      '創吉',
      '〒111-0034 Tokyo, Taito, Kaminarimon, 2 Chome−1−14',
    ],
    [
      '〒151-0051 Tokyo, Shibuya, Sendagaya, 1 Chome−5−5 我妻',
      '我妻',
      '〒151-0051 Tokyo, Shibuya, Sendagaya, 1 Chome−5−5',
    ],
    [
      '〒850-0841 Nagasaki, Dozamachi, 6−9 Ramen Hiiragi, 徳山ビル',
      'Ramen Hiiragi',
      '〒850-0841 Nagasaki, Dozamachi, 6−9, 徳山ビル',
    ],
    ['〒105-0011 東京都港区芝公園4丁目2−8 東京タワー', '東京タワー', '〒105-0011 東京都港区芝公園4丁目2−8'],
    [
      '〒104-0031 東京都中央区京橋1丁目7−1 TODA BUILDING 6階 CREATIVE MUSEUM TOKYO',
      'CREATIVE MUSEUM TOKYO',
      '〒104-0031 東京都中央区京橋1丁目7−1 TODA BUILDING 6階',
    ],
    [
      '〒761-3110 Kagawa, Kagawa District, Naoshima, 宮ノ浦2227',
      '〒761-3110 Kagawa, Kagawa District, Naoshima, 宮ノ浦2227',
    ],
  ])('%s', (label, name, address) => {
    expect(splitLabel(label)).toEqual({ name, address });
  });

  it('has nothing to say about nothing', () => {
    expect(splitLabel(undefined)).toEqual({});
    expect(splitLabel(', , ')).toEqual({ name: undefined, address: undefined });
  });
});

describe('townIn', () => {
  it.each([
    ['Paris', 'Paris'],
    ['Rome, Italy', 'Rome, Italy'],
    ['Via dei Vascellari, 29, 00153 Roma RM, Italy', 'Roma, Italy'],
    ['Av. Gustave Eiffel, 75007 Paris, France', 'Paris, France'],
    ['7 Carmine St, New York, NY 10014, United States', 'New York, United States'],
    ['1801 N Flagler Dr, West Palm Beach, FL', 'West Palm Beach, FL'],
    ['313 Orchard Rd, Singapore 238895', 'Singapore'],
    ['147 Wardour St, Soho, London W1F 8WD, UK', 'London, UK'],
    ['150 York St, Toronto, ON M5H 3S5, Canada', 'Toronto, Canada'],
    ['Bennelong Point, Sydney NSW 2000, Australia', 'Sydney, Australia'],
    ['R. Gonçalves Dias, 32 - Centro, Rio de Janeiro - RJ, 20050-030, Brazil', 'Rio de Janeiro, Brazil'],
    ['4-chome-2-8 Shibakoen, Minato City, Tokyo 105-0011, Japan', 'Tokyo, Japan'],
    ['Via Roma 5, Trastevere', 'Trastevere'],
    ['ul. Długa 5, 31-147 Kraków, Poland', 'Kraków, Poland'],
    ['Storgatan 5, 114 44 Stockholm', 'Stockholm'],
  ])('%s is in %s', (address, town) => {
    expect(townIn(address)).toBe(town);
  });

  it('has none for a missing address or one of digits', () => {
    expect(townIn(undefined)).toBeUndefined();
    expect(townIn('12345')).toBeUndefined();
    expect(townIn('Via Roma 5')).toBeUndefined();
  });
});

describe('postcodeIn', () => {
  it.each([
    ['Hauptstraße 5, 10827 Berlin', '10827'],
    ['Damrak 1, 1012 LG Amsterdam', '1012'],
    ['ul. Długa 5, 31-147 Kraków', '31-147'],
    ['Storgatan 5, 114 44 Stockholm', '114 44'],
    ['147 Wardour St, Soho, London W1F 8WD, UK', 'W1F 8WD'],
    ['Bennelong Point, Sydney NSW 2000, Australia', '2000'],
    ['7 Carmine St, New York, NY 10014, United States', '10014'],
    // the number of a house
    ['10014 Main Street, Springfield', undefined],
    ['Via Roma 5, Trastevere', undefined],
  ])('of %s is %s', (address, postcode) => {
    expect(postcodeIn(address)).toBe(postcode);
  });
});
