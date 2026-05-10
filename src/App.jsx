import { Routes, Route } from 'react-router-dom'
import PCDashboard from './components/PCDashboard'
import MobileCamera from './components/MobileCamera'

function App() {
  return (
    <Routes>
      <Route path="/" element={<PCDashboard />} />
      <Route path="/mobile" element={<MobileCamera />} />
    </Routes>
  )
}

export default App
