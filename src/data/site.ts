export const site = {
  name: '勾勾 gougou',
  title: '勾勾 gougou ｜ 插畫作品集',
  description:
    '勾勾 gougou 的獸人角色插畫集。從一個眨眼到舉起愛心肉球的小狗，看看勾勾筆下的角色與日常。',
  cover: 'wave',
  portrait: 'rest',
  introduction: [
    '獸人角色插畫創作者。',
    '勾勾筆下的角色，有的舉起肉球，有的對你眨眼，還有一隻正忙著吃披薩。仔細看看，誰的手心裡藏了一顆愛心？',
  ],
};

export const home = import.meta.env.BASE_URL.replace(/\/?$/, '/');
export const dogIcon = home + 'images/gougou-icon.png';
export const aboutUrl = home + 'about/';
export const workUrl = (id: string) => home + 'works/' + id + '/';

export function taipeiYear(date = new Date()) {
  return date.toLocaleDateString('en-US', { timeZone: 'Asia/Taipei', year: 'numeric' });
}

export const commissionUrl = home + 'commission/';
export const twitchLogin = 'dogxooo5568844';
export const social = {
  facebook: 'https://www.facebook.com/koukou.zeng.75',
  x: 'https://x.com/Goukogouko',
  twitch: 'https://www.twitch.tv/' + twitchLogin,
};
